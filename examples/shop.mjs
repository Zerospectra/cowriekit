// A tiny shop that runs fully offline: npm run build && node examples/shop.mjs
import { createServer } from "node:http";
import { assertPaid, memoryStore, nodeWebhookHandler, Paystack } from "cowriekit";
import { MOCK_CREDENTIALS, startMockServer } from "cowriekit/mock";

const PORT = Number(process.env.PORT ?? 3000);
const shop = `http://127.0.0.1:${PORT}`;
const mock = await startMockServer({
  webhookUrl: `${shop}/webhooks/{provider}`,
  webhookCopies: 2, // Providers do send duplicates.
});
const paystack = new Paystack({
  ...MOCK_CREDENTIALS.paystack,
  baseUrl: mock.baseUrl("paystack"),
});
const orders = new Map(); // Use a database in a real app.

const webhook = nodeWebhookHandler({
  provider: paystack,
  store: memoryStore(), // Use your database in a real app.
  async onEvent(event) {
    if (event.type !== "payment.succeeded") return;
    const order = orders.get(event.payment.reference);
    if (!order) return;
    assertPaid(await paystack.verifyPayment(order.reference), order);
    order.paid = true;
    console.log(`Order ${order.reference} is paid`);
  },
});

createServer(async (req, res) => {
  const url = new URL(req.url, shop);
  if (req.method === "POST" && url.pathname === "/webhooks/paystack") return webhook(req, res);
  if (url.pathname === "/buy") {
    const order = {
      reference: `order-${Date.now()}`,
      amount: 500000,
      currency: "NGN",
      paid: false,
    };
    orders.set(order.reference, order);
    const { checkoutUrl } = await paystack.createPayment({
      ...order,
      customer: { email: "ada@example.com" },
      redirectUrl: `${shop}/thanks`,
    });
    return res.writeHead(303, { location: checkoutUrl }).end();
  }
  res.setHeader("content-type", "text/html");
  if (url.pathname === "/thanks") {
    const paid = orders.get(url.searchParams.get("reference"))?.paid;
    return res.end(
      paid ? "<h1>Thank you, your order is paid.</h1>" : "<h1>We have not received payment.</h1>",
    );
  }
  res.end('<h1>Test shop</h1><p><a href="/buy">Buy for NGN 5,000</a></p>');
}).listen(PORT, "127.0.0.1", () => console.log(`Shop: ${shop}\nMock dashboard: ${mock.url}`));
