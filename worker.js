/**
 * Open-Source Anonymous School Counselor Bot (Cloudflare Worker) - v2.3
 * Admin & Code: English | Student Interface: Persian (Farsi)
 *
 * Features:
 *  - AES-GCM Encrypted Routing (cached key, optional ROUTE_SECRET) + Exact Message-ID Threading (#1)
 *  - 48-bit (12-char) Collision-Resistant Thread Aliases (backward-compatible with 6-char KV blocks)
 *  - Multi-Part Message & Caption Splitting + Non-Duplicate Media Caption Edits
 *  - Automatic Voice-Note & Video-Note Privacy Reminders (#3)
 *  - Clean 👍 Reaction Delivery Confirmations (#4)
 *  - Constant-Time X-Telegram-Bot-Api-Secret-Token Webhook Protection (#5)
 *  - Overflow-Safe Routing Tags & True Delivery Verification
 *  - Two-Way Live Message Editing & Anti-Self-Doxxing Guard
 *  - Private-Chat Enforcement & Non-Leaking Admin Commands
 *  - Privacy-Preserving Admin Shadowban (/block, /unblock, /blocklist via optional KV)
 * License: MIT
 */

export const ALIAS_BYTES = 6; // 12 hex chars (48 bits)
export const LEGACY_ALIAS_LENGTH = 6; // 6 hex chars (24 bits) from <= v2.2

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const BOT_TOKEN = env.BOT_TOKEN;
    const ADMIN_ID = String(env.ADMIN_ID || "").trim();
    const REPO_URL = env.REPO_URL || "https://github.com/NotPouria/telegram-secretline-bot";
    const BLOCKLIST = env.BLOCKLIST; // Optional Cloudflare KV Namespace binding
    const SECRET = env.ROUTE_SECRET || BOT_TOKEN; // Optional dedicated routing/alias secret

    if (!BOT_TOKEN || !ADMIN_ID) {
      return new Response(
        "⚠️ Missing Configuration: Set BOT_TOKEN and ADMIN_ID in Cloudflare Worker Variables.",
        { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } }
      );
    }

    const webhookSecret = await getWebhookSecret(BOT_TOKEN);

    // 1. One-click Webhook Registration
    if (url.pathname === "/register") {
      const webhookUrl = `${url.origin}/webhook`;
      const data = await tgApi(BOT_TOKEN, "setWebhook", {
        url: webhookUrl,
        secret_token: webhookSecret,
        allowed_updates: ["message", "edited_message", "callback_query"],
      });
      return new Response(
        data.ok
          ? `✅ Secured Webhook (v2.3) registered: ${webhookUrl}`
          : `❌ Failed: ${JSON.stringify(data)}`,
        { headers: { "content-type": "text/plain; charset=utf-8" } }
      );
    }

    // 2. Verified Telegram Webhook Endpoint
    if (url.pathname === "/webhook" && request.method === "POST") {
      const incomingSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
      if (!safeEqual(incomingSecret, webhookSecret)) {
        return new Response("Unauthorized", { status: 403 });
      }

      const ctx = {
        token: BOT_TOKEN,
        adminId: ADMIN_ID,
        repoUrl: REPO_URL,
        blocklistKv: BLOCKLIST,
        secret: SECRET,
      };

      try {
        const update = await request.json();
        if (update.message) {
          await handleMessage(update.message, ctx, false);
        } else if (update.edited_message) {
          await handleMessage(update.edited_message, ctx, true);
        } else if (update.callback_query) {
          await handleCallback(update.callback_query, BOT_TOKEN, REPO_URL);
        }
      } catch (err) {
        console.error("Webhook error:", err instanceof Error ? err.message : String(err));
      }
      return new Response("OK", { status: 200 });
    }

    return new Response(
      `🤖 Open-Source Anonymous School Counselor Bot (v2.3) is running.\nSource Code: ${REPO_URL}`,
      { headers: { "content-type": "text/plain; charset=utf-8" } }
    );
  },
};

export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function replyTo(id) {
  return id ? { reply_parameters: { message_id: id, allow_sending_without_reply: true } } : {};
}

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function splitText(text, maxLen = 3800) {
  const str = String(text ?? "");
  if (str.length <= maxLen) return [str];

  const chunks = [];
  let start = 0;
  const minBreakOffset = Math.floor(maxLen * 0.5);

  while (start < str.length) {
    if (str.length - start <= maxLen) {
      chunks.push(str.slice(start));
      break;
    }

    let end = start + maxLen;
    if (end - start > 1) {
      const code = str.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        end -= 1;
      }
    }

    const window = str.slice(start, end);
    const lastNewline = window.lastIndexOf("\n");
    const lastSpace = window.lastIndexOf(" ");

    let splitAt = end;
    let skipChars = 0;
    if (lastNewline > 0 && lastNewline >= minBreakOffset) {
      splitAt = start + lastNewline;
      skipChars = 1;
    } else if (lastSpace > 0 && lastSpace >= minBreakOffset) {
      splitAt = start + lastSpace;
      skipChars = 1;
    }

    chunks.push(str.slice(start, splitAt));
    start = splitAt + skipChars;
  }

  return chunks;
}

export async function getWebhookSecret(secret) {
  const enc = new TextEncoder();
  const hashBuffer = await crypto.subtle.digest("SHA-256", enc.encode(`webhook:${secret}`));
  return Array.from(new Uint8Array(hashBuffer))
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const keyCache = new Map();

export async function getCryptoKey(secret) {
  if (!keyCache.has(secret)) {
    const promise = (async () => {
      const enc = new TextEncoder();
      const keyMaterial = await crypto.subtle.digest("SHA-256", enc.encode(secret));
      return crypto.subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, [
        "encrypt",
        "decrypt",
      ]);
    })().catch((err) => {
      keyCache.delete(secret);
      throw err;
    });
    keyCache.set(secret, promise);
  }
  return keyCache.get(secret);
}

export async function getAnonAlias(chatId, secret, bytes = ALIAS_BYTES) {
  const enc = new TextEncoder();
  const hashBuffer = await crypto.subtle.digest("SHA-256", enc.encode(`${chatId}:${secret}`));
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.slice(0, bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function encryptRoute(chatId, msgId, secret) {
  const key = await getCryptoKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(`${chatId}:${msgId}`);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);

  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ciphertext), iv.length);

  return Array.from(combined).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function decryptRoute(hexToken, secret) {
  if (
    typeof hexToken !== "string" ||
    hexToken.length < 2 * (12 + 16 + 3) ||
    hexToken.length % 2 !== 0 ||
    !/^[0-9a-fA-F]+$/.test(hexToken)
  ) {
    throw new Error("Invalid routing token");
  }
  const key = await getCryptoKey(secret);
  const bytes = new Uint8Array(hexToken.match(/.{1,2}/g).map((b) => parseInt(b, 16)));
  const iv = bytes.slice(0, 12);
  const ciphertext = bytes.slice(12);
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  const decoded = new TextDecoder().decode(decrypted);
  const [chatId, msgId] = decoded.split(":");
  return { chatId, msgId: msgId ? Number(msgId) : undefined };
}

export async function isAliasBlocked(blocklistKv, alias) {
  if (!blocklistKv || !alias) return false;
  if (await blocklistKv.get(`block:${alias}`)) return true;
  if (alias.length > LEGACY_ALIAS_LENGTH) {
    if (await blocklistKv.get(`block:${alias.slice(0, LEGACY_ALIAS_LENGTH)}`)) return true;
  }
  return false;
}

// Extract the thread alias from command arg, authoritative trailing routing tag, or header fallback
export async function extractTargetAlias(msg, cmdText, secret) {
  const argMatch = cmdText.match(/^\/(?:un)?block\s+#?([0-9a-fA-F]{6,16})\b/i);
  if (argMatch) return argMatch[1].toLowerCase();

  if (msg.reply_to_message) {
    const original = msg.reply_to_message.text || msg.reply_to_message.caption || "";
    const rtMatch = original.match(/\[#RT_([0-9a-fA-F]+)\]\s*$/);
    if (rtMatch) {
      try {
        const { chatId } = await decryptRoute(rtMatch[1], secret);
        if (chatId) return await getAnonAlias(chatId, secret);
      } catch {
        // Fall back to header match if routing tag cannot be decrypted
      }
    }
    const threadMatch = original.match(/^[^\n]*\(Thread:\s*#([0-9a-fA-F]{6,16})\)/i);
    if (threadMatch) return threadMatch[1].toLowerCase();
  }
  return null;
}

async function tgApi(token, method, payload) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!data.ok) {
      console.error(method, data.error_code, data.description);
    }
    return data;
  } catch (err) {
    const description = err instanceof Error ? err.message : String(err);
    console.error(method, "network_error", description);
    return { ok: false, description };
  }
}

async function handleCallback(cb, token, repoUrl) {
  await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
  if (cb.message?.chat?.type !== "private") return;
  const chatId = cb.message?.chat?.id;
  if (!chatId) return;

  if (cb.data === "explain_privacy") {
    const privacyText =
      "🛡️ <b>چطور هویتت کاملاً مخفی می‌مونه؟</b>\n\n" +
      "۱. این ربات طوری برنامه‌نویسی شده که اصلاً به نام، نام خانوادگی، یوزرنیم یا عکس پروفایل تو دسترسی نداره و اون‌ها رو نمی‌خونه.\n\n" +
      "۲. ربات هیچ دیتابیس یا حافظه‌ای برای ذخیره اطلاعات دانش‌آموزها نداره.\n\n" +
      "۳. وقتی پیامی می‌فرستی، آیدی عددی تلگرامت با الگوریتم امنیتی <code>AES-GCM</code> قفل (رمزنگاری) میشه تا مشاور فقط بتونه به پیامت جواب بده، بدون اینکه بدونه فرستنده کیه.\n\n" +
      "۴. برای اینکه خیالت راحت باشه، کل کدهای این ربات به صورت <b>متن‌باز (Open-Source)</b> در گیت‌هاب منتشر شده و هر کسی می‌تونه کدهاش رو بررسی کنه.";

    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: privacyText,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "🔍 مشاهده کدهای ربات در GitHub", url: repoUrl }]],
      },
    });
  }
}

async function handleMessage(msg, ctx, isEdit = false) {
  const { token, adminId, repoUrl, blocklistKv, secret } = ctx;

  // Enforce private-chat-only operation (prevent group-chat flood/abuse)
  if (msg.chat?.type !== "private") {
    if ((msg.chat?.type === "group" || msg.chat?.type === "supergroup") && msg.chat.id) {
      await tgApi(token, "leaveChat", { chat_id: msg.chat.id });
    }
    return;
  }

  const senderId = String(msg.chat.id);
  const text = (msg.text || "").trim();

  // Handle /start and /source commands (ignore on edits)
  if (!isEdit && (text.startsWith("/start") || text.startsWith("/source"))) {
    const isAdmin = senderId === adminId;
    const welcomeText = isAdmin
      ? "👋 <b>Counselor Admin Mode Active (v2.3)!</b>\n\n" +
        "• <b>Reply:</b> Swipe to reply on any student message.\n" +
        "• <b>Block / Mute:</b> Reply with <code>/block</code> or send <code>/block #a4f9c281e3b0</code>.\n" +
        "• <b>Unblock:</b> Reply with <code>/unblock</code> or send <code>/unblock #a4f9c281e3b0</code>.\n" +
        "• <b>View Blocked:</b> Send <code>/blocklist</code>.\n" +
        "• Messages starting with <code>/</code> are never forwarded to students."
      : "سلام! 👋 به <b>صندوق پیام ناشناس مشاور</b> خوش اومدی. 🌱\n\n" +
        "برخلاف صندوق‌های قدیمی توی راهروی مدرسه که زیر دوربینن و هیچ راهی هم برای جواب دادن ندارن، اینجا یه فضای کاملاً امن و دوطرفه‌ست!\n\n" +
        "هر دغدغه، سوال، درد دل یا پیشنهادی داری، می‌تونی همین‌جا به صورت <b>متن، عکس یا حتی ویس</b> بفرستی:\n" +
        "🔹 نام، یوزرنیم و پروفایل تلگرامت <b>به هیچ وجه</b> برای من قابل دیدن نیست.\n" +
        "🔹 وقتی جوابت رو بدم، همین‌جا برات ارسال میشه و می‌تونیم بدون اینکه هویتت مشخص بشه با هم گفتگو کنیم.\n\n" +
        "هر وقت آماده بودی، پیامت رو پایین بنویس 👇";

    const keyboard = isAdmin
      ? [[{ text: "🔍 View Open-Source Repository (GitHub)", url: repoUrl }]]
      : [
          [{ text: "🔒 چطور ناشناس می‌مونم؟ (توضیح امنیت)", callback_data: "explain_privacy" }],
          [{ text: "🔍 مشاهده کد متن‌باز ربات (GitHub)", url: repoUrl }],
        ];

    await tgApi(token, "sendMessage", {
      chat_id: senderId,
      text: welcomeText,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: keyboard },
    });
    return;
  }

  // CASE A: Admin Actions & Replies
  if (senderId === adminId) {
    // 1. Admin commands (/block, /unblock, /blocklist, or any "/" command) must NEVER reach students
    if (text.startsWith("/")) {
      if (!isEdit && /^\/(block|unblock|blocklist)\b/i.test(text)) {
        if (!blocklistKv) {
          await tgApi(token, "sendMessage", {
            chat_id: adminId,
            text: "⚠️ <b>KV Binding Missing:</b>\nTo use blocking commands, open your Cloudflare Worker -> <b>Settings</b> -> <b>Bindings</b> -> Add a KV Namespace with the variable name <code>BLOCKLIST</code>.",
            parse_mode: "HTML",
          });
          return;
        }

        if (/^\/blocklist\b/i.test(text)) {
          const list = await blocklistKv.list({ prefix: "block:" });
          const aliases = list.keys.map((k) => `• <code>#${k.name.replace("block:", "")}</code>`);
          const listText =
            aliases.length > 0
              ? `🚫 <b>Blocked Thread Aliases (${aliases.length}):</b>\n\n${aliases.join("\n")}\n\n<i>Send /unblock #alias to unmute.</i>`
              : "✅ <b>No threads are currently blocked.</b>";
          await tgApi(token, "sendMessage", {
            chat_id: adminId,
            text: listText,
            parse_mode: "HTML",
          });
          return;
        }

        const isUnblock = /^\/unblock\b/i.test(text);
        const targetAlias = await extractTargetAlias(msg, text, secret);

        if (!targetAlias) {
          await tgApi(token, "sendMessage", {
            chat_id: adminId,
            text: `⚠️ Please <b>swipe to reply</b> on a student's message with <code>/${isUnblock ? "unblock" : "block"}</code>, or specify the thread alias (e.g., <code>/${isUnblock ? "unblock" : "block"} #a4f9c281e3b0</code>).`,
            parse_mode: "HTML",
          });
          return;
        }

        if (isUnblock) {
          await blocklistKv.delete(`block:${targetAlias}`);
          if (targetAlias.length > LEGACY_ALIAS_LENGTH) {
            await blocklistKv.delete(`block:${targetAlias.slice(0, LEGACY_ALIAS_LENGTH)}`);
          }
          await tgApi(token, "sendMessage", {
            chat_id: adminId,
            text: `✅ Thread <code>#${targetAlias}</code> has been <b>unblocked</b> and can message you again.`,
            parse_mode: "HTML",
            ...replyTo(msg.message_id),
          });
        } else {
          await blocklistKv.put(`block:${targetAlias}`, "true");
          await tgApi(token, "sendMessage", {
            chat_id: adminId,
            text: `🚫 Thread <code>#${targetAlias}</code> is now <b>shadowbanned</b>.\nFuture messages from this sender will be silently ignored without alerting them. Send <code>/unblock #${targetAlias}</code> anytime to undo.`,
            parse_mode: "HTML",
            ...replyTo(msg.message_id),
          });
        }
        return;
      }

      if (isEdit) {
        return;
      }

      await tgApi(token, "sendMessage", {
        chat_id: adminId,
        text: "⚠️ Unknown command. Messages starting with / are never forwarded to students.",
        ...replyTo(msg.message_id),
      });
      return;
    }

    // 2. Normal Admin Reply to a Student
    if (!msg.reply_to_message) {
      if (!isEdit) {
        await tgApi(token, "sendMessage", {
          chat_id: adminId,
          text: "⚠️ To answer a student, please <b>swipe to reply</b> directly on their message.",
          parse_mode: "HTML",
        });
      }
      return;
    }

    const originalContent = msg.reply_to_message.text || msg.reply_to_message.caption || "";
    const match = originalContent.match(/\[#RT_([0-9a-fA-F]+)\]\s*$/);

    if (!match) {
      if (!isEdit) {
        await tgApi(token, "sendMessage", {
          chat_id: adminId,
          text: "❌ Could not find a valid routing tag in the message you replied to.",
        });
      }
      return;
    }

    try {
      const { chatId: targetChatId, msgId: targetMsgId } = await decryptRoute(match[1], secret);
      let result;
      const replyText = msg.text || (isEdit ? msg.caption : "");

      if (replyText) {
        const chunks = splitText(replyText, 3800);
        const continuation = "\n\n🌱 <i>می‌تونی همین‌جا به گفتگو ادامه بدی:</i>";
        for (let i = 0; i < chunks.length; i++) {
          const partLabel = chunks.length > 1 ? ` (${i + 1}/${chunks.length})` : "";
          const heading = isEdit
            ? `✏️ <b>اصلاحیه پاسخ مشاور${partLabel}:</b>`
            : `💬 <b>پاسخ مشاور${partLabel}:</b>`;
          const suffix = i === chunks.length - 1 ? continuation : "";
          result = await tgApi(token, "sendMessage", {
            chat_id: targetChatId,
            text: `${heading}\n\n${escapeHtml(chunks[i])}${suffix}`,
            parse_mode: "HTML",
            ...(i === 0 ? replyTo(targetMsgId) : {}),
          });
          if (!result.ok) break;
        }
      } else {
        const mediaPrefix = isEdit ? "✏️ اصلاحیه پاسخ مشاور:" : "💬 پاسخ مشاور:";
        if (msg.caption && msg.caption.length > 950) {
          const firstCap = splitText(msg.caption, 940)[0];
          const remainder = msg.caption.slice(firstCap.length).replace(/^[ \n]/, "");
          const tailChunks = remainder ? splitText(remainder, 3800) : [];
          const totalParts = 1 + tailChunks.length;
          result = await tgApi(token, "copyMessage", {
            chat_id: targetChatId,
            from_chat_id: adminId,
            message_id: msg.message_id,
            caption: `${mediaPrefix} (1/${totalParts})\n\n${firstCap}`,
            ...replyTo(targetMsgId),
          });
          if (result.ok) {
            const mediaMsgId = result.result?.message_id;
            for (let i = 0; i < tailChunks.length; i++) {
              result = await tgApi(token, "sendMessage", {
                chat_id: targetChatId,
                text: `💬 <b>ادامه توضیح مشاور (${i + 2}/${totalParts}):</b>\n\n${escapeHtml(tailChunks[i])}`,
                parse_mode: "HTML",
                ...(i === 0 ? replyTo(mediaMsgId) : {}),
              });
              if (!result.ok) break;
            }
          }
        } else {
          result = await tgApi(token, "copyMessage", {
            chat_id: targetChatId,
            from_chat_id: adminId,
            message_id: msg.message_id,
            caption: msg.caption
              ? `${mediaPrefix}\n\n${msg.caption}`
              : mediaPrefix,
            ...replyTo(targetMsgId),
          });
        }
      }

      if (result.ok) {
        const reactRes = await tgApi(token, "setMessageReaction", {
          chat_id: adminId,
          message_id: msg.message_id,
          reaction: [{ type: "emoji", emoji: "👍" }],
        });
        if (!reactRes.ok && !isEdit) {
          await tgApi(token, "sendMessage", {
            chat_id: adminId,
            text: "✅ Reply delivered to student!",
            ...replyTo(msg.message_id),
          });
        }
      } else {
        await tgApi(token, "sendMessage", {
          chat_id: adminId,
          text: "❌ Delivery failed (the student may have blocked the bot).",
          ...replyTo(msg.message_id),
        });
      }
    } catch {
      await tgApi(token, "sendMessage", {
        chat_id: adminId,
        text: "❌ Failed to decrypt routing token.",
      });
    }
    return;
  }

  // CASE B: Student sends or edits an anonymous message (msg.from is NEVER accessed)

  // Anti-Self-Doxxing Guard: Block accidental contact or location sharing
  if (msg.contact || msg.location || msg.venue) {
    await tgApi(token, "sendMessage", {
      chat_id: senderId,
      text: "🛡️ <b>محافظت از حریم خصوصی:</b>\n\nبرای اینکه هویتت ۱۰۰٪ ناشناس بمونه، ارسال شماره تماس (Contact) و موقعیت مکانی (Location) در این ربات مسدود شده است. لطفاً پیامت رو به صورت متنی بفرست. 🌱",
      parse_mode: "HTML",
      ...replyTo(msg.message_id),
    });
    return;
  }

  const alias = await getAnonAlias(senderId, secret);

  // Check if this anonymous alias is shadowbanned in KV (supports 12-char and legacy 6-char keys)
  if (await isAliasBlocked(blocklistKv, alias)) {
    // Silently fake normal delivery so the troll does not switch accounts
    const fakeConfirmation = isEdit
      ? "✅ ویرایش پیامت برای مشاور ارسال شد. 🌱"
      : "✅ پیامت به صورت کاملاً ناشناس به دست مشاور رسید.\nبه محض بررسی، جوابش رو همین‌جا دریافت می‌کنی. 🌱";
    await tgApi(token, "sendMessage", {
      chat_id: senderId,
      text: fakeConfirmation,
      parse_mode: "HTML",
      ...replyTo(msg.message_id),
    });
    return;
  }

  const encryptedRoute = await encryptRoute(senderId, msg.message_id, secret);
  const mediaTag = msg.voice
    ? " [🎙️ Voice Note]"
    : msg.video_note
    ? " [📹 Video Note]"
    : "";
  const actionLabel = isEdit ? "✏️ Edited Anonymous Message" : "📩 New Anonymous Message";
  const header = `${actionLabel} (Thread: #${alias})${mediaTag}`;
  const footer = `[#RT_${encryptedRoute}]`;

  let adminResult;

  if (msg.text) {
    const chunks = splitText(msg.text, 3800);
    for (let i = 0; i < chunks.length; i++) {
      const partTag = chunks.length > 1 ? ` [${i + 1}/${chunks.length}]` : "";
      adminResult = await tgApi(token, "sendMessage", {
        chat_id: adminId,
        text: `${header}${partTag}\n\n${chunks[i]}\n\n${footer}`,
      });
      if (!adminResult || !adminResult.ok) break;
    }
  } else if (msg.photo || msg.video || msg.voice || msg.audio || msg.document) {
    if (msg.caption && msg.caption.length > 750) {
      const firstCap = splitText(msg.caption, 740)[0];
      const remainder = msg.caption.slice(firstCap.length).replace(/^[ \n]/, "");
      const tailChunks = remainder ? splitText(remainder, 3800) : [];
      const totalParts = 1 + tailChunks.length;
      adminResult = await tgApi(token, "copyMessage", {
        chat_id: adminId,
        from_chat_id: senderId,
        message_id: msg.message_id,
        caption: `${header} [1/${totalParts}]\n\n${firstCap}\n\n${footer}`,
      });
      if (adminResult && adminResult.ok) {
        const mediaMsgId = adminResult.result?.message_id;
        for (let i = 0; i < tailChunks.length; i++) {
          adminResult = await tgApi(token, "sendMessage", {
            chat_id: adminId,
            text: `${header} [${i + 2}/${totalParts}]\n\n${tailChunks[i]}\n\n${footer}`,
            ...(i === 0 ? replyTo(mediaMsgId) : {}),
          });
          if (!adminResult || !adminResult.ok) break;
        }
      }
    } else {
      const fullCaption = msg.caption
        ? `${header}\n\n${msg.caption}\n\n${footer}`
        : `${header}\n\n${footer}`;
      adminResult = await tgApi(token, "copyMessage", {
        chat_id: adminId,
        from_chat_id: senderId,
        message_id: msg.message_id,
        caption: fullCaption,
      });
    }
  } else {
    const copied = await tgApi(token, "copyMessage", {
      chat_id: adminId,
      from_chat_id: senderId,
      message_id: msg.message_id,
    });
    if (copied.ok) {
      adminResult = await tgApi(token, "sendMessage", {
        chat_id: adminId,
        text: `${header}\n⬆️ (Reply to this message to answer the student above)\n\n${footer}`,
        ...replyTo(copied.result?.message_id),
      });
    } else {
      adminResult = copied;
    }
  }

  if (!adminResult || !adminResult.ok) {
    await tgApi(token, "sendMessage", {
      chat_id: senderId,
      text: "❌ متأسفانه خطایی در ارسال پیام پیش اومد. لطفاً پیامت رو کوتاه‌تر کن یا دوباره امتحان کن.",
      ...replyTo(msg.message_id),
    });
    return;
  }

  const confirmationText = isEdit
    ? "✅ ویرایش پیامت برای مشاور ارسال شد. 🌱"
    : msg.voice
    ? "✅ ویس تو بدون نام و مشخصات برای مشاور ارسال شد.\n💡 <i>نکته: یادت باشه توی پیام صوتی، صدای خودت قابل شنیدنه! اگر می‌خوای صدات هم شناخته نشه، می‌تونی پیام متنی بفرستی.</i> 🌱"
    : msg.video_note
    ? "✅ ویدیو پیامت بدون نام و مشخصات برای مشاور ارسال شد.\n💡 <i>نکته: یادت باشه توی ویدیو مسیج، چهره و صدای خودت قابل تشخیصه! اگر می‌خوای کاملاً ناشناس بمونی، پیام متنی بفرست.</i> 🌱"
    : "✅ پیامت به صورت کاملاً ناشناس به دست مشاور رسید.\nبه محض بررسی، جوابش رو همین‌جا دریافت می‌کنی. 🌱";

  await tgApi(token, "sendMessage", {
    chat_id: senderId,
    text: confirmationText,
    parse_mode: "HTML",
    ...replyTo(msg.message_id),
  });
}
