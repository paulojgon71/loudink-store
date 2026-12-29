import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const supabase = createClient(
  process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// Portes (cêntimos). 0 = envio grátis. Define SHIPPING_CENTS no Vercel para cobrar portes.
const SHIPPING_CENTS = Number.parseInt(process.env.SHIPPING_CENTS || '0', 10);
const DISCOUNTS = { WELCOME10: 10 };
const PT_ZIP = /^\d{4}-\d{3}$/;
const MAX_QTY = 20;

const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { items, customer = {}, discountCode } = req.body || {};

    // ---- Validar cliente (só Portugal) ----
    const c = {
      name: clean(customer.name, 120),
      email: clean(customer.email, 200).toLowerCase(),
      phone: clean(customer.phone, 30),
      address: clean(customer.address, 300),
      city: clean(customer.city, 100),
      zip: clean(customer.zip, 8),
    };
    if (!c.name || !c.address || !c.city) return res.status(400).json({ error: 'Preenche nome, morada e cidade.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) return res.status(400).json({ error: 'Email inválido.' });
    if (!PT_ZIP.test(c.zip)) return res.status(400).json({ error: 'Código postal inválido (formato 1234-567). Só enviamos para Portugal.' });

    // ---- Validar artigos contra a base de dados (o preço vem sempre do Supabase) ----
    if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
      return res.status(400).json({ error: 'Carrinho vazio.' });
    }
    const ids = [...new Set(items.map((i) => i.id))];
    const { data: products, error: prodErr } = await supabase
      .from('products')
      .select('id, band, tour, price, sizes, colors, image_url, active')
      .in('id', ids);
    if (prodErr) throw prodErr;

    const byId = new Map(products.map((p) => [String(p.id), p]));
    const orderItems = [];
    for (const i of items) {
      const p = byId.get(String(i.id));
      const qty = Number.parseInt(i.qty, 10);
      if (!p || !p.active) return res.status(400).json({ error: 'Um dos produtos já não está disponível.' });
      if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) return res.status(400).json({ error: 'Quantidade inválida.' });
      const sizes = Array.isArray(p.sizes) ? p.sizes : ['S', 'M', 'L', 'XL', 'XXL'];
      const colors = Array.isArray(p.colors) ? p.colors : ['black'];
      if (!sizes.includes(i.size) || !colors.includes(i.color)) {
        return res.status(400).json({ error: `Tamanho ou cor inválidos para ${p.band}.` });
      }
      orderItems.push({ id: p.id, band: p.band, tour: p.tour, price: Number(p.price), size: i.size, color: i.color, qty, image_url: p.image_url });
    }

    // ---- Desconto (validado no servidor) ----
    const code = clean(discountCode, 30).toUpperCase();
    const pct = DISCOUNTS[code] || 0;

    const subtotal = orderItems.reduce((s, i) => s + i.price * i.qty, 0);
    const total = Math.round((subtotal * (1 - pct / 100) + SHIPPING_CENTS / 100) * 100) / 100;

    // ---- Registar a encomenda como pendente ----
    const orderNumber = 'LDK-' + Date.now().toString().slice(-6) + Math.floor(Math.random() * 90 + 10);
    const { error: insErr } = await supabase.from('orders').insert({
      order_number: orderNumber,
      customer_name: c.name,
      customer_email: c.email,
      customer_phone: c.phone,
      shipping_address: c.address,
      shipping_city: c.city,
      shipping_zip: c.zip,
      items: orderItems,
      total,
      status: 'pending',
      payment_status: 'awaiting',
    });
    if (insErr) throw insErr;

    // ---- Criar sessão Stripe Checkout ----
    const origin = process.env.SITE_URL || req.headers.origin || 'https://loudink.ink';

    let discounts;
    if (pct > 0) {
      const couponId = `${code}_${pct}`;
      try {
        await stripe.coupons.retrieve(couponId);
      } catch {
        await stripe.coupons.create({ id: couponId, percent_off: pct, duration: 'once', name: code });
      }
      discounts = [{ coupon: couponId }];
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      locale: 'pt',
      allowed_payment_method_types: ['card', 'mb_way', 'multibanco'],
      customer_email: c.email,
      client_reference_id: orderNumber,
      metadata: { order_number: orderNumber },
      payment_intent_data: { metadata: { order_number: orderNumber } },
      line_items: orderItems.map((i) => ({
        quantity: i.qty,
        price_data: {
          currency: 'eur',
          unit_amount: Math.round(i.price * 100),
          product_data: {
            name: `${i.band}${i.tour ? ' — ' + i.tour : ''}`,
            description: `Tamanho ${i.size} · Cor ${i.color}`,
            ...(i.image_url && /^https:\/\//.test(i.image_url) ? { images: [i.image_url] } : {}),
          },
        },
      })),
      ...(discounts ? { discounts } : {}),
      shipping_options: [{
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: SHIPPING_CENTS > 0 ? 'CTT Expresso (Portugal)' : 'Envio grátis CTT (Portugal)',
          fixed_amount: { amount: SHIPPING_CENTS, currency: 'eur' },
          delivery_estimate: {
            minimum: { unit: 'business_day', value: 2 },
            maximum: { unit: 'business_day', value: 3 },
          },
        },
      }],
      success_url: `${origin}/?checkout=success&order=${orderNumber}`,
      cancel_url: `${origin}/?checkout=cancel`,
    });

    return res.status(200).json({ url: session.url, orderNumber });
  } catch (err) {
    console.error('checkout error', err);
    const detail = process.env.VERCEL_ENV === 'production' ? '' : ` [detalhe: ${err?.message || err}]`;
    return res.status(500).json({ error: 'Não foi possível iniciar o pagamento. Tenta novamente.' + detail });
  }
}
