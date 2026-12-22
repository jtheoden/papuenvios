-- Demo data for the combo auto-deactivation flow. LOCAL disposable stack only (scripts/e2e-stack, DB :56322).
-- Run after scripts/e2e-seed.sql (currencies, rates, category). Idempotent: rows are matched by the DEMO- sku / name prefix.
--
-- Scenario (see .claude/docs/runbook_e2e-local.md, "Demo: combos"):
--   Desayuno  = Huevos x2 + Aceite x1
--   Completo  = Huevos x1 + Arroz x2 + Aceite x1 + Helado x1
--   Postre    = Helado x1 + Galletas x1
-- Deactivate Huevos and Helado: all three switch off. Activate Huevos only: Desayuno is offered, Completo is not
-- (Helado still off). Activate Helado: Completo and Postre are offered.

INSERT INTO public.products (sku, name_es, name_en, category_id, base_price, base_currency_id)
SELECT v.sku, v.n, v.n, c.id, v.price, cur.id
FROM (VALUES ('DEMO-HUEVOS','Huevos',3.00),('DEMO-ACEITE','Aceite',2.50),('DEMO-ARROZ','Arroz',1.20),
             ('DEMO-HELADO','Helado',4.00),('DEMO-GALLETAS','Galletas',1.80)) AS v(sku, n, price)
JOIN public.product_categories c ON c.slug = 'e2e-seed-category'
JOIN public.currencies cur ON cur.code = 'USD'
WHERE NOT EXISTS (SELECT 1 FROM public.products p WHERE p.sku = v.sku);

INSERT INTO public.inventory (product_id, quantity)
SELECT p.id, 20 FROM public.products p
WHERE p.sku LIKE 'DEMO-%' AND NOT EXISTS (SELECT 1 FROM public.inventory i WHERE i.product_id = p.id);

INSERT INTO public.combo_products (name_es, name_en, base_total_price, profit_margin)
SELECT v.n, v.n, v.price, 40
FROM (VALUES ('Demo Combo Desayuno', 8.50), ('Demo Combo Completo', 12.00), ('Demo Combo Postre', 5.80)) AS v(n, price)
WHERE NOT EXISTS (SELECT 1 FROM public.combo_products c WHERE c.name_es = v.n);

INSERT INTO public.combo_items (combo_id, product_id, quantity)
SELECT c.id, p.id, v.q
FROM (VALUES
  ('Demo Combo Desayuno','DEMO-HUEVOS',2),('Demo Combo Desayuno','DEMO-ACEITE',1),
  ('Demo Combo Completo','DEMO-HUEVOS',1),('Demo Combo Completo','DEMO-ARROZ',2),
  ('Demo Combo Completo','DEMO-ACEITE',1),('Demo Combo Completo','DEMO-HELADO',1),
  ('Demo Combo Postre','DEMO-HELADO',1),('Demo Combo Postre','DEMO-GALLETAS',1)
) AS v(combo, sku, q)
JOIN public.combo_products c ON c.name_es = v.combo
JOIN public.products p ON p.sku = v.sku
WHERE NOT EXISTS (SELECT 1 FROM public.combo_items ci WHERE ci.combo_id = c.id AND ci.product_id = p.id);
