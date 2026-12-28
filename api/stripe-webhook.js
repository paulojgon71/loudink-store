import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { sendPaidEmails, sendAwaitingMultibancoEmail } from './_lib/emails.js';

// A Stripe precisa do corpo "cru" do pedido para validar a assinatura
export const config = { api: { bodyParser: false } };

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const supabase = createClient(
  process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

const METHOD_LABELS = { card: 'Cartão', mb_way: 'MB WAY', multibanco: 'Multibanco', link: 'Link' };

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks);
}

async function paymentLabel(session) {
  try {
    if (!session.payment_intent) return 'Stripe';
    const pi = await stripe.paymentIntents.retrieve(session.payment_intent, { expand: ['latest_charge'] });
    const type = pi.latest_charge?.payment_method_details?.type;
    return METHOD_LABELS[type] || type || 'Stripe';
  } catch {
    return 'Stripe';
  }
}

// Marca como paga só se ainda não estava — garante que os emails saem uma única vez
async function markPaid(session) {
  const orderNumber = session.metadata?.order_number || session.client_reference_id;
  const { data, error } = await supabase
    .from('orders')
    .update({ payment_status: 'paid', status: 'paid' })
    .eq('order_number', orderNumber)
    .neq('payment_status', 'paid')
    .select();
  if (error) throw error;
  if (data && data.length > 0) {
    await sendPaidEmails(data[0], await paymentLabel(session));
  }
}

async function setStatus(session, fields) {
  const orderNumber = session.metadata?.order_number || session.client_reference_id;
  const { data, error } = await supabase
    .from('orders')
    .update(fields)
    .eq('order_number', orderNumber)
    .neq('payment_status', 'paid')
    .select();
  if (error) throw error;
  return data?.[0];
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  let event;
  try {
    const raw = await readRawBody(req);
    event = stripe.webhooks.constructEvent(raw, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature error:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    const session = event.data.object;
    switch (event.type) {
      case 'checkout.session.completed':
        if (session.payment_status === 'paid') {
          await markPaid(session);
        } else {
          // Multibanco: referência gerada, pagamento ainda por fazer
          const { data, error } = await supabase
            .from('orders')
            .update({ payment_status: 'awaiting_multibanco' })
            .eq('order_number', session.metadata?.order_number || session.client_reference_id)
            .eq('payment_status', 'awaiting')
            .select();
          if (error) throw error;
          if (data?.[0]) await sendAwaitingMultibancoEmail(data[0]);
        }
        break;
      case 'checkout.session.async_payment_succeeded':
        await markPaid(session);
        break;
      case 'checkout.session.async_payment_failed':
        await setStatus(session, { payment_status: 'failed', status: 'cancelled' });
        break;
      case 'checkout.session.expired':
        await setStatus(session, { payment_status: 'expired', status: 'cancelled' });
        break;
      default:
        break;
    }
    return res.status(200).json({ received: true });
  } catch (err) {
    console.error('Webhook handler error:', err);
    return res.status(500).json({ error: 'handler failed' });
  }
}
