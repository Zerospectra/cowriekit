export const THEME = `
:root{color-scheme:light dark;--bg:#f4f1ea;--card:#fff;--ink:#22201c;--soft:#6b665d;--line:#dcd6ca;--go:#17603f;--bad:#a3331f}
@media(prefers-color-scheme:dark){:root{--bg:#191815;--card:#24221e;--ink:#f1ede4;--soft:#aaa499;--line:#3d3a33;--go:#2d8a5e;--bad:#e58a76}}
*{box-sizing:border-box}
button:focus-visible{outline:3px solid var(--go);outline-offset:2px}`;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const shell = (title: string, content: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
${THEME}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{width:100%;max-width:400px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:28px}
h1{margin:0 0 4px;font-size:32px;line-height:1.2;overflow-wrap:anywhere}
p{margin:0 0 16px;color:var(--soft);overflow-wrap:anywhere}
.note{border-top:1px solid var(--line);padding-top:14px;margin:20px 0 0;font-size:14px}
button{width:100%;min-height:46px;margin-top:10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer}
button.go{background:var(--go);border-color:var(--go);color:#fff;font-weight:600}
</style></head><body><main>${content}</main></body></html>`;

export function checkoutPage(p: {
  provider: string;
  amount: number;
  currency: string;
  email: string;
  reference: string;
}): string {
  const amount = (p.amount / 100).toLocaleString("en", { minimumFractionDigits: 2 });
  return shell(
    "Test checkout",
    `
<h1>${escapeHtml(p.currency)} ${amount}</h1>
<p>${escapeHtml(p.email)}<br>Reference ${escapeHtml(p.reference)}</p>
<form method="post">
<button class="go" name="outcome" value="success">Pay</button>
${p.provider === "monnify" ? '<button name="outcome" value="underpaid">Pay only half</button>' : ""}
<button name="outcome" value="failed">Decline the payment</button>
<button name="outcome" value="abandoned">Leave without paying</button>
</form>
<p class="note">cowriekit test checkout, standing in for ${escapeHtml(p.provider)}. No real money moves.</p>`,
  );
}

export function messagePage(title: string, text: string): string {
  return shell(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>`);
}
