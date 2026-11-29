function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function generateReceiptHTML(data: any): string {
  return `
    <div style="font-family: sans-serif; padding: 20px;">
      <h1>Payment Receipt</h1>
      <p>Amount Paid: ${escapeHtml(data?.amount)}</p>
      <p>Method: ${escapeHtml(data?.method)}</p>
      <p>Date: ${escapeHtml(data?.date)}</p>
    </div>
  `;
}
