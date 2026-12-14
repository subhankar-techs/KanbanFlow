import sanitizeHtml from "sanitize-html";

/**
 * Fail-closed sender check. Only the topmost Authentication-Results header counts: it is added by our
 * receiving server, while lower ones can be forged by the sender. Needs dmarc=pass.
 */
export function senderVerified(authResults: unknown): boolean {
  const top = Array.isArray(authResults) ? authResults[0] : authResults;
  if (typeof top !== "string") return false;
  // Only DMARC proves SPF/DKIM aligns with the From domain; a bare spf/dkim pass may be for the attacker's own domain.
  // Parse per result (comments stripped, method token at segment start) so sender-controlled values such as
  // header.from=... or "(... dmarc=pass)" cannot fake it. Exactly one dmarc result, and it must be pass.
  // Quoted strings/escapes could hide a ';' from the split: fail closed rather than tokenize them.
  if (/["\\]/.test(top)) return false;
  let body = top;
  while (/\([^()]*\)/.test(body)) body = body.replace(/\([^()]*\)/g, ""); // nested comments, innermost first
  if (/[()]/.test(body)) return false; // unbalanced
  const dmarc = body
    .split(";")
    .map((s) => /^\s*dmarc\s*=\s*(\w+)/i.exec(s)?.[1]?.toLowerCase())
    .filter(Boolean);
  return dmarc.length === 1 && dmarc[0] === "pass";
}

/** Safe subset of email HTML: no scripts, iframes, forms, event handlers or javascript: URLs. */
export function sanitizeEmailHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(["img", "span", "font", "center", "h1", "h2", "u", "s"]),
    allowedAttributes: {
      "*": ["style", "align", "dir", "width", "height", "bgcolor", "color"],
      a: ["href", "name", "target", "title"],
      img: ["src", "alt", "title", "width", "height"],
      font: ["face", "size", "color"],
      td: ["colspan", "rowspan", "valign", "style", "width", "align", "bgcolor"],
      th: ["colspan", "rowspan", "valign", "style", "width", "align", "bgcolor"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["http", "https", "data", "cid"] },
    transformTags: { a: sanitizeHtml.simpleTransform("a", { target: "_blank", rel: "noopener noreferrer nofollow" }) },
  });
}

export function htmlToText(html: string): string {
  const named: Record<string, string> = { nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
  return sanitizeHtml(html.replace(/<(br|\/p|\/div|\/li|\/tr)\s*\/?>/gi, "\n"), { allowedTags: [], allowedAttributes: {} })
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
      e[0] === "#" ? String.fromCodePoint(parseInt(e.slice(e[1] === "x" || e[1] === "X" ? 2 : 1), e[1] === "x" || e[1] === "X" ? 16 : 10) || 32) : named[e.toLowerCase()] ?? m
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function textToHtml(text: string): string {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<div style="white-space:pre-wrap">${esc}</div>`;
}

/** "Re: Fwd: RE: Hello" -> "hello" — used only as a fallback when headers don't match a thread. */
export function normalizeSubject(subject: string): string {
  return subject.replace(/^\s*((re|fw|fwd|aw|sv)(\[\d+\])?\s*:\s*)+/i, "").trim().toLowerCase();
}

export function replySubject(subject: string): string {
  return /^\s*re\s*:/i.test(subject) ? subject : `Re: ${subject}`;
}

/** Splits a References / In-Reply-To header value into <id> tokens. */
export function parseMessageIds(value: string | string[] | undefined | null): string[] {
  if (!value) return [];
  const joined = Array.isArray(value) ? value.join(" ") : value;
  return joined.match(/<[^<>\s]+>/g) ?? [];
}

/** Headers for replying to `parent`. References is capped so long threads stay under header limits. */
export function replyHeaders(parent: { message_id: string; references: string[] | null }) {
  const refs = [...(parent.references ?? []), parent.message_id].filter((v, i, a) => a.indexOf(v) === i);
  return { inReplyTo: parent.message_id, references: refs.slice(-20) };
}

export function newMessageId(fromEmail: string): string {
  const domain = fromEmail.split("@")[1] || "localhost";
  return `<${crypto.randomUUID()}@${domain}>`;
}
