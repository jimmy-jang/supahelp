const EMAIL_SHAPED = /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;

function card(value) {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19 || /^0+$/.test(digits)) return false;
  let total = 0;
  for (let i = digits.length - 1, double = false; i >= 0; i--, double = !double) {
    let n = Number(digits[i]);
    if (double) n *= 2;
    total += n > 9 ? n - 9 : n;
  }
  return total % 10 === 0;
}

const secretLabel =
  "(?:password|passwd|pwd|secret|client[_ -]?secret|(?:access|refresh|auth|session)[_ -]?(?:token|key)|token|api[_ -]?key)";
// An unquoted value ends where a neighbouring labelled value starts.
const nextLabel = String.raw`[^a-z0-9](?:(?:${secretLabel}\b["']?|(?:proxy-)?authorization|(?:set-)?cookie)[ \t]*[:=]|bearer[ \t])`;
const labelledSecret = new RegExp(
  String.raw`(?<![a-z0-9])(${secretLabel}\b["']?[ \t]*[:=][ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|\[[^\]\r\n]*\]|(?:(?!${nextLabel})[^\s,;}\r\n])+)`,
  "gi",
);
const bearer = new RegExp(
  String.raw`(?<![a-z0-9])Bearer[ \t]+(?:(?!${nextLabel}|[^a-z0-9][a-z][a-z0-9+.-]{0,30}:\/\/)[a-z0-9._~+/=-])+`,
  "gi",
);
const email = String.raw`[\p{L}\p{N}.!#$%&'*+/=?^_${"`"}{|}~-]+@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,63}`;
// Separators such as / | = are legal in a local part, so touching addresses
// match as one run. The lookbehind keeps each run to a single start position.
const emailRun = new RegExp(
  String.raw`(?<![\p{L}\p{N}.!#$%&'*+/=?^_${"`"}{|}~-])(?:${email})+`,
  "gu",
);
const emailInRun = new RegExp(String.raw`([^\p{L}\p{N}]?)${email}`, "gu");
const phone = String.raw`\d(?:[ ().-]{0,20}\d){6,14}(?!\d)`;
const labelledPhones = new RegExp(
  String.raw`(?<![a-z0-9])((?:phone|mobile|tel|call)[ \t]*[:=/|]?[ \t]*)(\(?${phone}(?:[ \t]*[/|=][ \t]*\(?${phone})*)`,
  "gi",
);
const phonePattern = new RegExp(String.raw`\(?${phone}`, "g");
const internationalPhone = new RegExp(String.raw`\+${phone}`, "g");

function maskNumbers(text, spacedOnly = false) {
  const use = (value) => !spacedOnly || /[ ()]/.test(value);
  const maskCard = (value) => (use(value) && card(value) ? "[CARD]" : value);
  const maskPhone = (value) => (use(value) ? "[PHONE]" : value);
  return (
    text
      // Standard layouts first: the general pass also swallows a CVV or expiry.
      .replace(
        /(?<![\p{L}\p{N}])(?:\d{13,19}|\d{4}(?:[ -]\d{4}){3}|\d{4}[ -]\d{6}[ -]\d{5})(?![\p{L}\p{N}])/gu,
        maskCard,
      )
      .replace(/(?<![\p{L}\p{N}])(?:\d[ -]?){12,18}\d(?![\p{L}\p{N}])/gu, maskCard)
      .replace(internationalPhone, maskPhone)
      .replace(
        labelledPhones,
        (_, label, phones) => label + phones.replace(phonePattern, maskPhone),
      )
  );
}

// shortcut: these formats are finite; expand with regression fixtures when new leaks are found.
function maskPatterns(text) {
  // Spaced numbers go first so a touching email, link or token cannot take part
  // of one. Unspaced numbers go last because they can be part of an address.
  const masked = maskNumbers(text, true)
    .replace(
      /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )?PRIVATE KEY-----|$)/g,
      "[SECRET]",
    )
    .replace(bearer, "Bearer [SECRET]")
    .replace(labelledSecret, "$1[SECRET]")
    // After labelled secrets, so a link cannot take the label off a quoted value.
    .replace(/(?<![a-z0-9])(?:[a-z][a-z0-9+.-]*:\/\/|supahelp:|www\.)[^\s<>"`]+/gi, "[LINK]")
    .replace(
      /(?<![a-z0-9])(authorization|proxy-authorization|cookie|set-cookie)[ \t]*[:=][ \t]*[^\r\n]+/gi,
      "$1: [SECRET]",
    )
    .replace(
      /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{8,}|[sr]k_(?:live|test)_[A-Za-z0-9]{8,}|whsec_[A-Za-z0-9]{8,}|xox[abposr]-[A-Za-z0-9-]{8,}|sbp_[A-Za-z0-9]{8,}|glpat-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|npm_[A-Za-z0-9]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35})(?![A-Za-z0-9])/g,
      "[SECRET]",
    )
    .replace(/(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[SECRET]")
    .replace(emailRun, (run) =>
      run.replace(emailInRun, (_, separator, offset) =>
        offset ? `${separator}[EMAIL]` : "[EMAIL]",
      ),
    );
  return maskNumbers(masked);
}

// Requests permit text excerpts. Drop Markdown link labels and targets too.
export const maskRequestText = (text) =>
  maskPatterns(text.replace(/!?\[[^\]\r\n]*\]\([^\r\n)]*\)/g, "[LINK]")).replace(
    new RegExp(EMAIL_SHAPED.source, "gi"),
    "[EMAIL]",
  );
