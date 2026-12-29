import { Resend } from 'resend';

const resend = new Resend(process.env.RESEND_API_KEY);
const OWNER_EMAIL = process.env.ORDER_NOTIFY_EMAIL || 'paulojgon71@gmail.com';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const euro = (n) => `${Number(n).toFixed(2)}€`;

const itemsTable = (items) => `
  <table style="width:100%;margin-top:16px;border-collapse:collapse">
    <tbody>${items.map((i) => `
      <tr>
        <td style="padding:8px;color:#e8e0d0;border-bottom:1px solid #333">${esc(i.band)}${i.tour ? ` — ${esc(i.tour)}` : ''}</td>
        <td style="padding:8px;color:#e8e0d0;border-bottom:1px solid #333;text-align:center">Tam. ${esc(i.size)} · ${esc(i.color)}</td>
        <td style="padding:8px;color:#e8e0d0;border-bottom:1px solid #333;text-align:center">${esc(i.qty)}</td>
        <td style="padding:8px;color:#e8e0d0;border-bottom:1px solid #333;text-align:right">${euro(i.price * i.qty)}</td>
      </tr>`).join('')}
    </tbody>
  </table>`;

const wrap = (inner) => `
  <div style="font-family:monospace;background:#0a0a0a;color:#e8e0d0;padding:32px">
    ${inner}
    <p style="margin-top:32px;color:#666;font-size:12px">Loudink — loudink.ink</p>
  </div>`;

const address = (o) => `${esc(o.shipping_address)}, ${esc(o.shipping_zip)} ${esc(o.shipping_city)}`;

// Pagamento confirmado: notifica o dono da loja e o cliente
export async function sendPaidEmails(order, paymentLabel) {
  await resend.emails.send({
    from: 'Loudink <noreply@loudink.ink>',
    to: OWNER_EMAIL,
    subject: `💰 Encomenda paga ${order.order_number}`,
    html: wrap(`
      <h2 style="color:#cc2200">Encomenda paga — ${esc(order.order_number)}</h2>
      <p><b>Pagamento:</b> ${esc(paymentLabel)}</p>
      <p><b>Cliente:</b> ${esc(order.customer_name)}</p>
      <p><b>Email:</b> ${esc(order.customer_email)}</p>
      <p><b>Telefone:</b> ${esc(order.customer_phone)}</p>
      <p><b>Morada:</b> ${address(order)}</p>
      ${itemsTable(order.items)}
      <p style="margin-top:16px;font-size:18px"><b>Total pago: ${euro(order.total)}</b></p>
    `),
  });

  await resend.emails.send({
    from: 'Loudink <noreply@loudink.ink>',
    to: order.customer_email,
    subject: `Pagamento confirmado — encomenda ${order.order_number}`,
    html: wrap(`
      <h2 style="color:#cc2200">Obrigado, ${esc(order.customer_name)}!</h2>
      <p>Recebemos o pagamento da tua encomenda <b>${esc(order.order_number)}</b>.</p>
      <p style="margin-top:16px">Vamos preparar a tua t-shirt e enviá-la por CTT para:</p>
      <p style="margin-top:8px">${address(order)}</p>
      ${itemsTable(order.items)}
      <p style="margin-top:16px;font-size:18px"><b>Total: ${euro(order.total)}</b></p>
    `),
  });
}

// Multibanco: referência gerada, à espera de pagamento
export async function sendAwaitingMultibancoEmail(order) {
  await resend.emails.send({
    from: 'Loudink <noreply@loudink.ink>',
    to: order.customer_email,
    subject: `Encomenda ${order.order_number} — aguarda pagamento Multibanco`,
    html: wrap(`
      <h2 style="color:#cc2200">Quase lá, ${esc(order.customer_name)}!</h2>
      <p>A tua encomenda <b>${esc(order.order_number)}</b> está reservada.</p>
      <p style="margin-top:16px">Paga com a referência Multibanco (entidade, referência e montante) que te foi
      mostrada no fim do checkout. Assim que o pagamento for confirmado, enviamos-te um email e preparamos o envio.</p>
      ${itemsTable(order.items)}
      <p style="margin-top:16px;font-size:18px"><b>Total: ${euro(order.total)}</b></p>
    `),
  });
}
