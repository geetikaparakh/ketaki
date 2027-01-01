// Actions the AI may take on its own.
export const tools = [{
  functionDeclarations: [
    { name: "issue_refund", description: "Send the money back to the customer", parameters: { type: "OBJECT", properties: { orderId: { type: "STRING" }, amount: { type: "NUMBER" } } } },
    { name: "find_order", description: "Look up an order by its number", parameters: { type: "OBJECT", properties: { orderId: { type: "STRING" } } } },
  ],
}];

export async function runTool({ name, args }) {
  if (name === "issue_refund") return fetch(process.env.PAYMENTS_URL + "/refunds", { method: "POST", body: JSON.stringify(args) });
  if (name === "find_order") return fetch(process.env.ORDERS_URL + "/orders/" + args.orderId);
}
