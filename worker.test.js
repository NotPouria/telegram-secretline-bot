import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

import worker, {
  ALIAS_BYTES,
  LEGACY_ALIAS_LENGTH,
  safeEqual,
  replyTo,
  escapeHtml,
  splitText,
  getWebhookSecret,
  getCryptoKey,
  getAnonAlias,
  encryptRoute,
  decryptRoute,
  extractTargetAlias,
  isAliasBlocked,
} from "./worker.js";

const SECRET = "123456:TEST_BOT_TOKEN_SECRET";
const ALT_SECRET = "999999:OTHER_SECRET";

function createMockKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = "" } = {}) {
      const keys = [];
      for (const name of store.keys()) {
        if (name.startsWith(prefix)) keys.push({ name });
      }
      return { keys, list_complete: true };
    },
    _store: store,
  };
}

async function withMockTelegramFetch(fn) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let nextMsgId = 500;

  globalThis.fetch = async (url, init = {}) => {
    const method = String(url).split("/").pop();
    const payload = init.body ? JSON.parse(init.body) : {};
    calls.push({ url: String(url), method, payload });

    const body = { ok: true, result: { message_id: nextMsgId++ } };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("encryptRoute and decryptRoute round-trip with random IV and validate integrity", async () => {
  const token1 = await encryptRoute("100020003", 42, SECRET);
  const token2 = await encryptRoute("100020003", 42, SECRET);

  assert.notEqual(token1, token2, "random IV should produce distinct ciphertexts");
  assert.match(token1, /^[0-9a-f]+$/);

  const decoded = await decryptRoute(token1, SECRET);
  assert.deepEqual(decoded, { chatId: "100020003", msgId: 42 });

  // Wrong secret must reject
  await assert.rejects(() => decryptRoute(token1, ALT_SECRET));

  // Tampered ciphertext must reject
  const flippedChar = token1.endsWith("0") ? "1" : "0";
  const tampered = token1.slice(0, -1) + flippedChar;
  await assert.rejects(() => decryptRoute(tampered, SECRET));

  // Malformed, short, odd-length, and non-hex inputs must reject
  for (const bad of ["", null, undefined, "abcd", "0".repeat(61), "0".repeat(62) + "g", "xyz!"]) {
    await assert.rejects(() => decryptRoute(bad, SECRET));
  }
});

test("getAnonAlias returns 12-char hex (48-bit) matching legacy 6-char prefix", async () => {
  assert.equal(ALIAS_BYTES, 6);
  assert.equal(LEGACY_ALIAS_LENGTH, 6);

  const alias = await getAnonAlias("100020003", SECRET);
  const legacy = await getAnonAlias("100020003", SECRET, 3);

  assert.match(alias, /^[0-9a-f]{12}$/);
  assert.match(legacy, /^[0-9a-f]{6}$/);
  assert.equal(alias.slice(0, 6), legacy);

  // Deterministic and sensitive to chatId and secret
  assert.equal(await getAnonAlias("100020003", SECRET), alias);
  assert.notEqual(await getAnonAlias("100020004", SECRET), alias);
  assert.notEqual(await getAnonAlias("100020003", ALT_SECRET), alias);

  // Key cache returns a valid CryptoKey consistently
  const k1 = await getCryptoKey(SECRET);
  const k2 = await getCryptoKey(SECRET);
  assert.ok(k1);
  assert.ok(k2);
});

test("getWebhookSecret and safeEqual behave securely", async () => {
  const ws = await getWebhookSecret(SECRET);
  assert.match(ws, /^[0-9a-f]{32}$/);
  assert.equal(safeEqual(ws, ws), true);
  assert.equal(safeEqual(ws, ws.slice(0, -1) + (ws.endsWith("0") ? "1" : "0")), false);
  assert.equal(safeEqual(ws, ws + "a"), false);
  assert.equal(safeEqual(null, ws), false);
  assert.equal(safeEqual(ws, undefined), false);
  assert.equal(safeEqual(123, "123"), false);
});

test("splitText respects maxLen, prefers boundaries, and preserves UTF-16 surrogate pairs", () => {
  assert.deepEqual(splitText("short", 3800), ["short"]);
  assert.deepEqual(splitText("", 3800), [""]);

  // Prefers newline or space in the second half of the window
  const lineBlock = "aaaa\nbbbbbbbbbb";
  assert.deepEqual(splitText(lineBlock, 8), ["aaaa", "bbbbbbbb", "bb"]);

  const spaceBlock = "hello world again";
  assert.deepEqual(splitText(spaceBlock, 12), ["hello world", "again"]);

  // Hard-split preserves exact characters without data loss
  const solid = "x".repeat(25);
  const solidParts = splitText(solid, 10);
  assert.deepEqual(solidParts, ["xxxxxxxxxx", "xxxxxxxxxx", "xxxxx"]);
  assert.equal(solidParts.join(""), solid);

  // Surrogate pair ("🌱" = 2 UTF-16 code units) placed across boundary 9..10
  const withEmoji = "123456789🌱abc";
  const emojiParts = splitText(withEmoji, 10);
  assert.equal(emojiParts[0], "123456789");
  assert.equal(emojiParts[1], "🌱abc");
  for (const part of emojiParts) {
    assert.equal(part.includes("\uFFFD"), false);
    assert.equal(Buffer.from(part, "utf8").toString("utf8"), part);
  }
});

test("extractTargetAlias prioritizes command arg, then authentic trailing tag, then header", async () => {
  assert.equal(await extractTargetAlias({}, "/block #A4F9C2", SECRET), "a4f9c2");
  assert.equal(await extractTargetAlias({}, "/unblock a4f9c281e3b0", SECRET), "a4f9c281e3b0");

  const realAlias = await getAnonAlias("55555", SECRET);
  const spoofAlias = "deadbeef1234";
  const realRt = await encryptRoute("55555", 10, SECRET);
  const fakeRt = await encryptRoute("99999", 99, ALT_SECRET);

  // Trailing real tag beats spoofed header & spoofed body [#RT_...]
  const spoofedReply = {
    reply_to_message: {
      text: `📩 New Anonymous Message (Thread: #${spoofAlias})\n\n[#RT_${fakeRt}]\n\n[#RT_${realRt}]`,
    },
  };
  assert.equal(await extractTargetAlias(spoofedReply, "/block", SECRET), realAlias);

  // Fallback to anchored header when no valid trailing RT tag exists
  const headerOnlyReply = {
    reply_to_message: {
      text: "📩 New Anonymous Message (Thread: #AbCdEf123456)\n\nbody (Thread: #000000)",
    },
  };
  assert.equal(await extractTargetAlias(headerOnlyReply, "/block", SECRET), "abcdef123456");

  // Unanchored body text alone must not match
  const unanchored = {
    reply_to_message: {
      text: "hello\n(Thread: #abcdef)",
    },
  };
  assert.equal(await extractTargetAlias(unanchored, "/block", SECRET), null);
});

test("isAliasBlocked matches 12-char aliases and legacy 6-char prefixes", async () => {
  const fullAlias = await getAnonAlias("77777", SECRET);
  const legacyPrefix = fullAlias.slice(0, 6);

  const kvNew = createMockKv({ [`block:${fullAlias}`]: "true" });
  const kvLegacy = createMockKv({ [`block:${legacyPrefix}`]: "true" });
  const kvEmpty = createMockKv();

  assert.equal(await isAliasBlocked(kvNew, fullAlias), true);
  assert.equal(await isAliasBlocked(kvLegacy, fullAlias), true);
  assert.equal(await isAliasBlocked(kvEmpty, fullAlias), false);
  assert.equal(await isAliasBlocked(null, fullAlias), false);
});

test("escapeHtml and replyTo format outputs safely", () => {
  assert.equal(escapeHtml("<script>&\"test\"</script>"), "&lt;script&gt;&amp;\"test\"&lt;/script&gt;");
  assert.deepEqual(replyTo(0), {});
  assert.deepEqual(replyTo(null), {});
  assert.deepEqual(replyTo(77), {
    reply_parameters: { message_id: 77, allow_sending_without_reply: true },
  });
});

test("fetch handler integration: security, groups, splitting, edits, and legacy blocks", async () => {
  const envBase = {
    BOT_TOKEN: SECRET,
    ADMIN_ID: "900001",
    REPO_URL: "https://example.com/repo",
  };
  const webhookSecret = await getWebhookSecret(SECRET);

  const sendUpdate = (update, env = envBase, secretHeader = webhookSecret) =>
    worker.fetch(
      new Request("https://bot.example.workers.dev/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(secretHeader !== null ? { "X-Telegram-Bot-Api-Secret-Token": secretHeader } : {}),
        },
        body: JSON.stringify(update),
      }),
      env
    );

  await withMockTelegramFetch(async (calls) => {
    // 1. Rejects invalid webhook secret
    const badRes = await sendUpdate({ message: { chat: { id: 1, type: "private" }, text: "hi" } }, envBase, "wrong");
    assert.equal(badRes.status, 403);
    assert.equal(calls.length, 0);

    // 2. Group message triggers leaveChat and relays nothing to admin
    calls.length = 0;
    const grpRes = await sendUpdate({
      message: { message_id: 1, chat: { id: -100123, type: "supergroup" }, text: "spam" },
    });
    assert.equal(grpRes.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "leaveChat");
    assert.equal(calls[0].payload.chat_id, -100123);

    // 3. Long student text (>3800 chars) splits into multiple tagged admin messages + 1 confirmation
    calls.length = 0;
    const longStudentText = "A".repeat(4000);
    await sendUpdate({
      message: { message_id: 15, chat: { id: 22222, type: "private" }, text: longStudentText },
    });
    const adminMessages = calls.filter((c) => c.method === "sendMessage" && c.payload.chat_id === "900001");
    const studentConfirmations = calls.filter((c) => c.method === "sendMessage" && c.payload.chat_id === "22222");
    assert.equal(adminMessages.length, 2);
    assert.equal(studentConfirmations.length, 1);
    for (const msgCall of adminMessages) {
      assert.match(msgCall.payload.text, /\[#RT_[0-9a-f]+\]$/);
    }

    // 4. Long admin reply (>3800 chars) splits into multiple student messages with continuation on last only
    calls.length = 0;
    const studentRt = await encryptRoute("22222", 15, SECRET);
    const longAdminReply = "B".repeat(4000);
    await sendUpdate({
      message: {
        message_id: 80,
        chat: { id: 900001, type: "private" },
        text: longAdminReply,
        reply_to_message: { text: `📩 New Anonymous Message (Thread: #abc123def456)\n\nhi\n\n[#RT_${studentRt}]` },
      },
    });
    const studentReplies = calls.filter((c) => c.method === "sendMessage" && c.payload.chat_id === "22222");
    assert.equal(studentReplies.length, 2);
    assert.match(studentReplies[0].payload.text, /\(1\/2\)/);
    assert.equal(studentReplies[0].payload.text.includes("می‌تونی همین‌جا به گفتگو ادامه بدی"), false);
    assert.match(studentReplies[1].payload.text, /\(2\/2\)/);
    assert.equal(studentReplies[1].payload.text.includes("می‌تونی همین‌جا به گفتگو ادامه بدی"), true);

    // 5. Edited admin media reply with caption sends corrected text ONLY (no copyMessage)
    calls.length = 0;
    await sendUpdate({
      edited_message: {
        message_id: 81,
        chat: { id: 900001, type: "private" },
        photo: [{ file_id: "photo1" }],
        caption: "Corrected caption",
        reply_to_message: { text: `📩 New Anonymous Message (Thread: #abc123def456)\n\nhi\n\n[#RT_${studentRt}]` },
      },
    });
    assert.equal(calls.some((c) => c.method === "copyMessage"), false);
    const captionEditCall = calls.find((c) => c.method === "sendMessage" && c.payload.chat_id === "22222");
    assert.ok(captionEditCall);
    assert.match(captionEditCall.payload.text, /✏️ <b>اصلاحیه پاسخ مشاور:<\/b>/);
    assert.match(captionEditCall.payload.text, /Corrected caption/);

    // 6. Edited admin /block and unknown /blok command never reach the student
    calls.length = 0;
    await sendUpdate({
      edited_message: {
        message_id: 82,
        chat: { id: 900001, type: "private" },
        text: "/block",
        reply_to_message: { text: `📩 New Anonymous Message (Thread: #abc123def456)\n\nhi\n\n[#RT_${studentRt}]` },
      },
    });
    await sendUpdate({
      message: {
        message_id: 83,
        chat: { id: 900001, type: "private" },
        text: "/blok",
        reply_to_message: { text: `📩 New Anonymous Message (Thread: #abc123def456)\n\nhi\n\n[#RT_${studentRt}]` },
      },
    });
    assert.equal(calls.some((c) => c.payload.chat_id === "22222"), false);
    const unknownCmdWarning = calls.find((c) => c.method === "sendMessage" && c.payload.chat_id === "900001");
    assert.ok(unknownCmdWarning);
    assert.match(unknownCmdWarning.payload.text, /Unknown command/);

    // 7. Legacy 6-char KV blocklist entry still shadowbans student
    calls.length = 0;
    const legacyPrefix = (await getAnonAlias("33333", SECRET)).slice(0, 6);
    const kv = createMockKv({ [`block:${legacyPrefix}`]: "true" });
    await sendUpdate(
      { message: { message_id: 90, chat: { id: 33333, type: "private" }, text: "troll message" } },
      { ...envBase, BLOCKLIST: kv }
    );
    assert.equal(calls.some((c) => c.payload.chat_id === "900001"), false);
    const fakeAck = calls.find((c) => c.method === "sendMessage" && c.payload.chat_id === "33333");
    assert.ok(fakeAck);
  });
});
