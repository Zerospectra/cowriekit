import { THEME } from "./checkout.js";

/** Static page. All data arrives as JSON and is inserted as text, never as HTML. */
export function dashboardPage(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>cowriekit mock server</title>
<style>${THEME}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,sans-serif}
main{max-width:1120px;margin:0 auto;padding:32px 20px 64px}
header{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between}
h1{margin:0;font-size:24px}
h2{margin:36px 0 10px;font-size:17px}
p{margin:4px 0;color:var(--soft);overflow-wrap:anywhere}
.scroll{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:10px}
table{width:100%;border-collapse:collapse}
th,td{padding:10px 14px;text-align:left;white-space:nowrap}
th{font-size:13px;font-weight:600;color:var(--soft)}
td{border-top:1px solid var(--line)}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
.good{color:var(--go);font-weight:600}.bad{color:var(--bad);font-weight:600}
.empty{padding:18px 14px;margin:0}
button{margin-right:6px;padding:5px 11px;border:1px solid var(--line);border-radius:7px;background:transparent;color:inherit;font:inherit;font-size:14px;cursor:pointer}
button:hover{border-color:var(--soft)}
button:disabled{opacity:.5;cursor:default}
#error{color:var(--bad);min-height:1.5em}
</style></head><body><main>
<header><h1>cowriekit mock server</h1><button id="reset">Clear everything</button></header>
<p id="hook"></p><p id="error" role="status"></p>
<h2>Payments</h2><div class="scroll" id="payments"></div>
<h2>Transfers</h2><div class="scroll" id="transfers"></div>
<h2>Webhooks sent</h2><div class="scroll" id="webhooks"></div>
</main><script>
const $ = (id) => document.getElementById(id);
const money = (x) => x.currency + " " + (x.amount / 100).toLocaleString("en", { minimumFractionDigits: 2 });
const time = (x) => new Date(x).toLocaleTimeString();
let last = "";

async function call(action, body) {
  const res = await fetch("/__mock/" + action, body && {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message);
  return data;
}
function act(label, action, body) {
  const b = document.createElement("button");
  b.textContent = label;
  b.onclick = async () => {
    b.disabled = true;
    try { await call(action, body); $("error").textContent = ""; }
    catch (e) { $("error").textContent = e.message; }
    last = ""; refresh();
  };
  return b;
}
function status(text) {
  const s = document.createElement("span");
  s.textContent = text;
  const n = Number(text);
  if (text === "success" || (n >= 200 && n < 300)) s.className = "good";
  else if (text !== "pending" && text !== "abandoned") s.className = "bad";
  return s;
}
function table(id, empty, heads, rows) {
  const box = $(id);
  box.replaceChildren();
  if (!rows.length) {
    const p = document.createElement("p");
    p.className = "empty"; p.textContent = empty;
    return box.append(p);
  }
  const t = document.createElement("table");
  const head = t.createTHead().insertRow();
  for (const h of heads) {
    const th = document.createElement("th");
    th.textContent = h; if (h === "Amount") th.className = "num";
    head.append(th);
  }
  const body = t.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    row.forEach((cell, i) => {
      const td = tr.insertCell();
      if (heads[i] === "Amount") td.className = "num";
      td.append(...(Array.isArray(cell) ? cell : [cell]));
    });
  }
  box.append(t);
}
async function refresh() {
  let s;
  try { s = await call("state"); } catch { $("error").textContent = "The mock server has stopped."; return; }
  const now = JSON.stringify(s);
  if (now === last) return;
  if (!last) $("error").textContent ||= "";
  last = now;
  $("hook").textContent = s.webhookUrl ? "Webhooks go to " + s.webhookUrl : "Webhooks are off. Restart with --webhook <url> to receive them.";
  table("payments", "No payments yet. Create one from your app.", ["Time", "Provider", "Reference", "Amount", "Status", "Actions"],
    s.payments.toReversed().map((p) => [time(p.createdAt), p.provider, p.reference, money(p), status(p.status),
      p.status === "pending"
        ? [act("Pay", "complete", { reference: p.reference }),
           ...(p.provider === "monnify" ? [act("Underpay", "complete", { reference: p.reference, outcome: "underpaid" })] : []),
           act("Decline", "complete", { reference: p.reference, outcome: "failed" })]
        : ""]));
  table("transfers", "No transfers yet.", ["Time", "Provider", "Reference", "Amount", "Status", "Actions"],
    s.transfers.toReversed().map((t) => [time(t.createdAt), t.provider, t.reference, money(t), status(t.status),
      t.status === "pending"
        ? [act("Succeed", "complete-transfer", { reference: t.reference }), act("Fail", "complete-transfer", { reference: t.reference, outcome: "failed" })]
        : ""]));
  table("webhooks", "None sent yet.", ["Time", "Provider", "Event", "Reference", "Your app said", "Actions"],
    s.webhooks.toReversed().map((w) => [time(w.sentAt), w.provider, w.event, w.reference,
      status(w.status ? String(w.status) : w.error || "waiting"), act("Send again", "resend", { reference: w.reference })]));
}
$("reset").onclick = async () => { await call("reset", {}); last = ""; refresh(); };
refresh(); setInterval(refresh, 1000);
</script></body></html>`;
}
