import { Injectable } from '@nestjs/common';
import { AppError, paginationMeta } from '@nairacloud/common';
import { InvoiceModel } from '@nairacloud/mongoose';

@Injectable()
export class InvoicesService {
  async listForUser(userId: string, page: number, limit: number) {
    const where = { userId };
    const [total, items] = await Promise.all([
      InvoiceModel.countDocuments(where),
      InvoiceModel.find(where)
        .sort({ createdAt: 'desc' })
        .skip((page - 1) * limit)
        .limit(limit),
    ]);
    return { items, meta: paginationMeta(page, limit, total) };
  }

  async getForUser(userId: string, id: string) {
    const invoice = await InvoiceModel.findOne({ _id: id, userId });
    if (!invoice) throw new AppError('NOT_FOUND', 'Invoice not found', 404);
    return invoice;
  }

  async pdf(userId: string, id: string) {
    const invoice = await InvoiceModel.findOne({ _id: id, userId });
    if (!invoice) throw new AppError('NOT_FOUND', 'Invoice not found', 404);
    if (invoice.pdfUrl) return { url: invoice.pdfUrl };

    const lines = Array.isArray(invoice.lineItems) ? invoice.lineItems : [];
    const rows =
      lines.length === 0
        ? `<tr><td colspan="4">Plan renewal</td><td style="text-align:right">₦${Number(invoice.amountNgn).toLocaleString('en-NG')}</td></tr>`
        : lines
            .map((item: any) => {
              const label = item.label || item.plan || 'Line';
              const qty = item.quantity ?? item.count ?? 1;
              const unit = item.unit ? ` ${item.unit}` : '';
              const unitPrice = Number(item.unitPriceNgn ?? 0);
              const amount = Number(item.amountNgn ?? 0);
              return `<tr>
                <td>${escapeHtml(label)}</td>
                <td style="text-align:right">${qty}${escapeHtml(unit)}</td>
                <td style="text-align:right">₦${unitPrice.toLocaleString('en-NG')}</td>
                <td style="text-align:right">₦${amount.toLocaleString('en-NG')}</td>
              </tr>`;
            })
            .join('');

    return {
      number: invoice.number,
      amountNgn: invoice.amountNgn,
      status: invoice.status,
      dueDate: invoice.dueDate,
      paidAt: invoice.paidAt,
      lineItems: lines,
      html: `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Invoice ${escapeHtml(String(invoice.number))}</title>
<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:2rem auto;color:#111}
table{width:100%;border-collapse:collapse;margin-top:1.5rem}th,td{padding:.5rem;border-bottom:1px solid #e5e5e5;text-align:left}
th{font-size:.75rem;text-transform:uppercase;color:#666}.total{font-size:1.25rem;font-weight:600;margin-top:1rem}</style></head>
<body>
<h1>NairaCloud Invoice ${escapeHtml(String(invoice.number))}</h1>
<p>Status: ${escapeHtml(String(invoice.status))}</p>
<table>
<thead><tr><th>Description</th><th style="text-align:right">Qty</th><th style="text-align:right">Unit</th><th style="text-align:right">Amount</th></tr></thead>
<tbody>${rows}</tbody>
</table>
<p class="total">Total: ₦${Number(invoice.amountNgn).toLocaleString('en-NG')}</p>
</body></html>`,
    };
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
