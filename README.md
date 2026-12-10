# 🔒 صندوق پیام ناشناس مشاور مدرسه | Telegram SecretLine Bot

این مخزن حاوی کدهای کامل ربات تلگرام **صندوق پیام ناشناس مشاور** است. هدف از انتشار عمومی (Open-Source) این کدها، شفافیت کامل و اطمینان خاطر دانش‌آموزان از حفظ حریم خصوصی‌شان است.

### 🛡️ این ربات چطور امنیت و ناشناس بودن شما را تضمین می‌کند؟
۱. **عدم دسترسی به اطلاعات پروفایل:** در کدهای فایل `worker.js`، ربات به هیچ عنوان نام (`first_name`)، نام خانوادگی (`last_name`) یا نام کاربری (`username`) فرستنده پیام را نمی‌خواند.
۲. **بدون ذخیره پیام یا هویت دانش‌آموز:** این ربات روی زیرساخت ابری Cloudflare Workers اجرا می‌شود و هیچ پایگاه داده‌ای (Database) برای ذخیره تاریخچه پیام‌ها یا اطلاعات دانش‌آموزان ندارد (حتی در صورت فعال‌سازی قابلیت اختیاری مسدودسازی، فقط کدهای هش‌شده یک‌طرفه ذخیره می‌شوند).
۳. **رمزنگاری دوطرفه (`AES-GCM`):** برای اینکه مشاور بتواند بدون دیدن هویت شما به پیامتان پاسخ دهد، شناسه چت شما با استاندارد امنیتی `AES-GCM` قفل می‌شود و فقط در لحظه ارسال پاسخ، توسط ربات رمزگشایی می‌شود.
۴. **نکته درباره صدا و تصویر:** با اینکه ربات نام و مشخصات شما را نمی‌خواند، ارسال ویس، ویدیو پیام یا عکس شخصی می‌تواند صدا، چهره یا محیط شما را برای گیرنده آشکار کند؛ اگر می‌خواهید کاملاً ناشناس بمانید، پیام متنی بفرستید.

---

## 🌐 English Overview (For Developers & Educators)

**Telegram SecretLine Bot** is a lightweight, two-way anonymous relay bot built for Cloudflare Workers with a **zero-database core (plus optional Cloudflare KV moderation)**. Originally created to replace physical school counselor drop-boxes (which lack privacy and two-way communication), it allows students to reach out for support anonymously and receive replies directly inside Telegram.

### Key Features
* **True Sender Anonymity:** Never accesses `msg.from` (names, usernames, or profile info).
* **Zero-Database Core (Optional KV Moderation):** Uses Web Crypto API (`AES-GCM` + `SHA-256`) to encrypt routing tokens directly inside message footers—no SQL or message database is ever used. An optional `BLOCKLIST` KV namespace can be bound only for anonymous shadowbanning.
* **Collision-Resistant Thread Aliases:** Generates a 12-character (48-bit) one-way hash (`#a4f9c281e3b0`) so the counselor knows when the same anonymous student is continuing a conversation, while remaining backward-compatible with legacy 6-character KV blocklist entries.
* **Automatic Long-Message Splitting & Private-Chat Enforcement:** Long messages and captions are split cleanly into multi-part messages instead of being truncated, and non-private/group chats are automatically rejected and exited.
* **English Admin / Persian User Interface:** Counselor notifications and code are in English; student-facing messages and privacy explanations are in Persian.

### Quick Deployment (Cloudflare Workers)
1. Fork or clone this repository.
2. Connect the repository to a Cloudflare Worker (`wrangler.toml` is pre-configured).
3. Add the following in **Settings -> Variables and Secrets** (and **Bindings** if using moderation):
   * `BOT_TOKEN`: Your Telegram Bot token from `@BotFather`
   * `ADMIN_ID`: Your numeric Telegram chat ID
   * `REPO_URL`: Link to your public GitHub repository
   * `ROUTE_SECRET` *(optional)*: Dedicated secret for encrypting routing tags and deriving thread aliases (falls back to `BOT_TOKEN` if unset). **Warning:** Setting or changing `ROUTE_SECRET` after deployment changes every student's alias and invalidates existing routing tags and blocklist entries.
   * `BLOCKLIST` *(optional KV namespace binding)*: Enables `/block`, `/unblock`, and `/blocklist`. Stores only hashed thread aliases (`block:<alias>`), never chat IDs or message contents. Configure via **Settings -> Bindings** in the Cloudflare Dashboard or uncomment the `[[kv_namespaces]]` block in `wrangler.toml`.
4. Visit `https://<your-worker>.workers.dev/register` once in your browser to register the Telegram webhook.

### Admin Moderation Commands
All commands starting with `/` sent by the counselor are intercepted and **never** forwarded to students:
* `/start` or `/source` — Show the counselor quick-help menu and repository link.
* `/block` *(reply to a student message)* or `/block #a4f9c281e3b0` — Shadowban a thread alias so future messages receive a fake delivery confirmation and are not forwarded.
* `/unblock` *(reply or `#alias`)* — Remove a thread alias (including legacy 6-character entries) from the blocklist.
* `/blocklist` — List all currently blocked thread aliases.

### Running Tests
Unit and integration tests use Node.js's built-in test runner with zero external dependencies (Node.js 18+):
```bash
node --test
# or
npm test
```

### Threat Model & Limits of Anonymity
* **Operator trust:** Anyone who holds `BOT_TOKEN` (or `ROUTE_SECRET`)—i.e., whoever controls the Cloudflare Worker deployment—can technically decrypt routing tags or call the Telegram Bot API to look up the sender's account. For stronger separation, have a trusted technical party deploy the bot rather than the counselor directly.
* **Platform visibility:** Telegram itself routes all messages and sees sender/recipient metadata and content on its servers.
* **Content-based identification:** Voice notes, video notes, photos, documents, and distinctive writing style can identify a student even when Telegram profile metadata is hidden.

### v2.3 Changes
* **Private-chat enforcement:** Automatically ignores non-private chats/callbacks and leaves groups/supergroups to prevent group-flood abuse.
* **Multi-part message & caption splitting:** Splits long texts and media captions across multiple messages in both directions instead of silently truncating.
* **Non-duplicate media caption edits:** Editing the caption on an admin media reply sends only the corrected caption text labeled `✏️ اصلاحیه پاسخ مشاور:` instead of resending the media file.
* **48-bit (12-char) collision-resistant aliases:** Doubles alias length from 6 to 12 hex characters to prevent birthday-paradox collisions in larger schools, while preserving compatibility with existing 6-char `BLOCKLIST` KV entries.
* **Routing & moderation hardening:** Anchors `[#RT_...]` parsing to the trailing footer and validates token structure to prevent student-text spoofing; derives `/block` targets from decrypted routing tags when replying.
* **Non-leaking admin commands:** Messages starting with `/` (including edits and typos) are never forwarded to students.
* **Video-note privacy reminder:** Adds `[📹 Video Note]` tagging and a Persian face/voice privacy reminder for round video notes.
* **Optional `ROUTE_SECRET` & cached AES key:** Supports separating the routing/alias key from `BOT_TOKEN` while caching the imported `CryptoKey` per worker isolate.
* **API & webhook resilience + unit tests:** Uses constant-time comparison for `X-Telegram-Bot-Api-Secret-Token`, migrates to `reply_parameters`, wraps `tgApi` to avoid unhandled throws/sensitive logs, always answers callback queries, and adds `worker.test.js` (`node --test`).
