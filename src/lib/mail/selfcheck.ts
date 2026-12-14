// Self-check for the pure mail logic. Run: npx tsx src/lib/mail/selfcheck.ts
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { decrypt, encrypt } from "./crypto";
import { htmlToText, newMessageId, normalizeSubject, parseMessageIds, replyHeaders, replySubject, sanitizeEmailHtml, senderVerified } from "./message";
import { accountCreateSchema, sendSchema } from "./validation";

process.env.EMAIL_ENCRYPTION_KEY ??= randomBytes(32).toString("base64"); // crypto reads the key lazily

// crypto: round trip, random IV, tamper detection
const enc = encrypt("app-password-123");
assert.equal(decrypt(enc), "app-password-123");
assert.notEqual(encrypt("x"), encrypt("x"));
assert.ok(!enc.includes("app-password"));
const parts = enc.split(":");
parts[3] = Buffer.from("tampered!!").toString("base64");
assert.throws(() => decrypt(parts.join(":")));

// sanitization
const dirty = `<p onclick="x()">Hi<script>alert(1)</script><a href="javascript:alert(1)">l</a><iframe src="//evil"></iframe><img src="https://a/b.png" onerror="x()"></p>`;
const clean = sanitizeEmailHtml(dirty);
assert.ok(!/script|onclick|onerror|javascript:|iframe/i.test(clean), clean);
assert.ok(clean.includes(`src="https://a/b.png"`));
assert.equal(htmlToText("<p>Hello</p><p>World &amp; co</p>"), "Hello\nWorld & co");
assert.equal(htmlToText("&#39;a&#x27; &lt;b&gt; &unknown;"), "'a' <b> &unknown;");

// sender authentication (fail closed, topmost header only)
assert.equal(senderVerified(undefined), false);
assert.equal(senderVerified("mx.zohomail.com; spf=pass; dkim=none; dmarc=pass"), true);
assert.equal(senderVerified("mx.zohomail.com; spf=softfail; dmarc=none"), false);
assert.equal(senderVerified("mx.zohomail.com; spf=none; dkim=none"), false);
assert.equal(senderVerified(["mx.zohomail.com; dmarc=fail", "evil; dmarc=pass"]), false);
assert.equal(senderVerified(["mx.zohomail.com; dmarc=pass", "evil; dmarc=fail"]), true);
assert.equal(senderVerified("mx.zohomail.com; spf=pass; dmarc=none"), false); // unaligned
assert.equal(senderVerified("mx.zohomail.com; dkim=pass header.d=evil.com; dmarc=none"), false);
// parser differential: dmarc=pass smuggled into values/comments must not count
assert.equal(senderVerified("mx.zohomail.com; spf=pass smtp.mailfrom=dmarc=pass.evil.com; dmarc=fail header.from=x.com"), false);
assert.equal(senderVerified("mx.zohomail.com; spf=pass (sender; dmarc=pass) ; dmarc=fail"), false);
assert.equal(senderVerified("mx.zohomail.com; dmarc=pass; dmarc=fail"), false);
assert.equal(senderVerified("mx.zohomail.com; spf=pass (a (b) ; dmarc=pass)"), false); // nested comment
assert.equal(senderVerified(`mx.zohomail.com; spf=pass smtp.mailfrom="x;dmarc=pass"@evil.com`), false); // quoted
assert.equal(senderVerified("mx.zohomail.com; spf=pass (unbalanced ; dmarc=pass"), false);
assert.equal(senderVerified("mx.zohomail.com; dmarc=pass (p=reject (nested) dis=none) header.from=x.com"), true);
assert.equal(senderVerified("mx.zohomail.com;\r\n\tspf=pass smtp.mailfrom=a@x.com;\r\n\tdmarc=pass (p=reject) header.from=x.com"), true);

// threading helpers
assert.equal(normalizeSubject("Re: FWD: re[2]: Project update"), "project update");
assert.equal(replySubject("Re: Hi"), "Re: Hi");
assert.equal(replySubject("Hi"), "Re: Hi");
assert.deepEqual(parseMessageIds("<a@x> <b@y>\r\n <c@z>"), ["<a@x>", "<b@y>", "<c@z>"]);
assert.deepEqual(parseMessageIds(undefined), []);
assert.deepEqual(replyHeaders({ message_id: "<c@z>", references: ["<a@x>", "<b@y>"] }), { inReplyTo: "<c@z>", references: ["<a@x>", "<b@y>", "<c@z>"] });
assert.deepEqual(replyHeaders({ message_id: "<a@x>", references: ["<a@x>"] }).references, ["<a@x>"]);
assert.match(newMessageId("me@acme.io"), /^<[0-9a-f-]{36}@acme\.io>$/);

// validation: hosts, port/TLS combos
const base = { email: "Me@Acme.io", smtpHost: "smtp.zoho.eu", smtpPort: 465, smtpSecurity: "ssl", imapHost: "imap.zoho.eu", imapPort: 993, username: "me@acme.io", password: "p" };
assert.equal(accountCreateSchema.parse(base).email, "me@acme.io");
assert.ok(accountCreateSchema.safeParse({ ...base, smtpHost: "smtppro.zohocloud.ca", imapHost: "imappro.zohocloud.ca" }).success);
assert.ok(!accountCreateSchema.safeParse({ ...base, smtpHost: "smtp.gmail.com" }).success);
assert.ok(!accountCreateSchema.safeParse({ ...base, smtpHost: "smtp.zoho.eu.evil.com" }).success);
assert.ok(!accountCreateSchema.safeParse({ ...base, smtpPort: 587 }).success); // 587 needs STARTTLS
assert.ok(accountCreateSchema.safeParse({ ...base, smtpPort: 587, smtpSecurity: "starttls" }).success);
assert.ok(!accountCreateSchema.safeParse({ ...base, imapPort: 143 }).success);

const send = { accountId: crypto.randomUUID(), to: ["a@b.co"], subject: "s", body: "b", idempotencyKey: "abcdefgh" };
assert.ok(sendSchema.safeParse(send).success);
assert.ok(!sendSchema.safeParse({ ...send, to: [] }).success);
assert.ok(!sendSchema.safeParse({ ...send, to: ["not-an-email"] }).success);
assert.ok(!sendSchema.safeParse({ ...send, body: "x".repeat(1_000_001) }).success);

console.log("mail selfcheck: all assertions passed");
