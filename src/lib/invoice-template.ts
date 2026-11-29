function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function generateInvoiceHTML(data: any): string {
  return `
    <div style="font-family: sans-serif; padding: 20px;">
      <h1>Invoice #${escapeHtml(data?.id)}</h1>
      <p>Amount: ${escapeHtml(data?.amount)}</p>
      <p>Date: ${escapeHtml(data?.date)}</p>
    </div>
  `;
}
