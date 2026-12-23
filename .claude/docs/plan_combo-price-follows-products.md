# Plan: el precio de los combos sigue al de sus productos (v0.6.0)

## Context
Solicitud del cliente: al cambiar el precio de un producto una sola vez, todos los combos que lo contienen deben
reflejarlo (admin y web pública), multiplicando por la cantidad incluida y respetando el margen/descuento propio de cada combo.

**Es factible y la causa está confirmada en el código.** `combo_products.final_price` es una columna generada
(`round(base_total_price * (1 + profit_margin/100), 2)`) y `base_total_price` es un valor GUARDADO que solo se recalcula
cuando el admin crea/edita el combo (`createCombo`/`updateCombo` en `src/lib/comboService.js`: suma `base_price × cantidad`).
Nada lo recalcula cuando cambia el precio de un producto. El catálogo público, el carrito (`cartPricing.js`) y el checkout
leen ese `final_price` guardado (`publicPricing.js`, `cartAvailabilityService.js`), por eso el combo queda "estático".

**Hallazgo de riesgo (evidencia en `supabase/migrations/20261110100000_catalog_cost_cup_reprice.sql`, líneas 31-41):** datos reales
mostraron combos con `base_total_price` entre 5 % y 25 % POR ENCIMA de la suma de sus productos. Recalcular "desde cero"
recortaría precios en silencio. Además la pantalla de administración (`computeComboPricing`, `src/lib/comboUtils.js`) ya prefiere
la suma viva de componentes sobre el valor guardado, así que admin y cliente pueden ver precios distintos hoy.

Limitación de esta sesión: el conector de Supabase devuelve "sin permiso", no pude leer producción. El diseño no depende de ello
(no hay backfill) y la medición de la deriva actual queda como paso de verificación previo a aplicar en producción.

## Decisión de diseño (la más segura): propagación por diferencia (delta), en la base de datos
Un disparador `AFTER UPDATE OF base_price` en `products` ajusta cada combo que lo contiene:
`base_total_price += (precio_nuevo − precio_viejo) × cantidad_en_el_combo`.
- No hay backfill ni cambia ningún precio al desplegar: solo se mueve cuando alguien cambia el precio de un producto. Aditivo y reversible
  (la operación es simétrica: volver el producto al precio anterior devuelve el combo exactamente).
- Conserva el recargo/descuento que cada combo ya tiene sobre la suma de sus productos y el margen propio (`profit_margin`),
  que se aplica después sobre el total, exactamente como hoy.
- Una sola fuente de verdad en el servidor: web pública, carrito, checkout y admin leen el mismo valor. Sirve también para
  cambios hechos fuera de la interfaz.
- Se aplica a combos activos E inactivos (para que un combo reactivado más tarde tenga el precio correcto).
- Alternativa descartada: recalcular suma exacta (recorta precios de combos con recargo) y calcular en el cliente (el cliente
  público no ve `base_price`: está restringido a admin por las RPC `admin_list_*_costs`).

Reglas de borde: (1) si `app.catalog_reprice = 'on'` (repricing masivo, ya ajusta combos por razón) el disparador no hace nada,
para no duplicar; (2) si cambia `base_currency_id` el disparador no propaga (un delta entre monedas no tiene sentido; el
admin ya bloquea componentes en moneda no base); (3) suelo en 0 (CHECK `base_total_price >= 0`); (4) un producto repetido
en el mismo combo se suma por cantidad total; (5) bloqueo de filas de combos en orden por `id` antes de actualizar
(evita interbloqueos; el delta es conmutativo, así que actualizaciones concurrentes son correctas).

## Cortes verticales (cada uno: implementación → corrección → verificación → bitácora)

### Corte 1 — Base de datos (el valor de negocio)
- `supabase/migrations/20261223100000_combo_price_follows_products.sql`: función `trg_sync_combo_price_on_product_price()`
  (SECURITY DEFINER, `search_path = public, pg_temp`, EXECUTE revocado a PUBLIC/anon/authenticated) + disparador. Aditiva.
- `supabase/rollbacks/20261223100000_combo_price_follows_products_down.sql`: elimina disparador y función.
- Test `src/tests/concurrency/comboPriceFollowsProducts.test.js` (BD local `papuenvios_test`, patrón de
  `comboAutoDeactivation.test.js` y fixtures `seedProduct/seedCombo`): sube/baja de precio con cantidad ×N; dos combos y un
  combo con dos productos; el recargo existente se conserva; `final_price` y el margen propio se recalculan; combos inactivos
  también; simetría (subir y volver deja el valor original exacto); suelo en 0; cambio de moneda no propaga; guard del repricing
  masivo (sin duplicar); sin cambio de precio no toca nada (ni `updated_at`); cambios concurrentes de dos productos del mismo combo
  suman bien; el rollback deja el sistema como antes; la función no es invocable por anon/authenticated.
- Verificar además que `order_items` guarda el precio al momento de comprar (pedidos pasados no cambian): lectura de
  `20261019100000_phase15_s3_order_items_guard.sql` + test.

### Corte 2 — Administración y experiencia (que se vea igual en admin y web)
- `computeComboPricing` (`src/lib/comboUtils.js`): usar el `base_total_price` guardado como verdad cuando es > 0 (es lo que paga el
  cliente) y la suma de componentes solo como respaldo. Ajustar sus tests; mantener `evaluateComboPricing`/advertencias de margen.
- `VendorInventoryTab.jsx` + `VendorPage.jsx`: tras guardar un producto con precio cambiado, refrescar combos
  (`onCombosRefresh`, ya disponible en `ProductContext.refreshCombos`) y avisar cuántos combos se actualizaron (mismo patrón que
  `countCombosDeactivatedByProduct` en `comboService.js`); textos ES/EN en `src/translations`.
- Ayuda de administrador (`src/lib/helpContent.js`): entrada nueva "Los combos siguen el precio de sus productos" (qué hace,
  que conserva recargo y margen, que editar el combo vuelve a la suma exacta).
- Tests unitarios: `comboUtils` (guardado como verdad, respaldo), `VendorInventoryTab` (refresco + aviso solo si cambió el precio).

### Corte 3 — Cierre y trazabilidad
- Versión 0.6.0 (MINOR: funcionalidad nueva) en `package.json` y `package-lock.json`; entrada en `.claude/TRACKING_PROGRESS.md`
  con cada decisión y su motivo; copiar este plan a `.claude/docs/plan_combo-price-follows-products.md`.
- Rama `feat/combo-price-follows-products` en este worktree; commits en español, sin atribución; un único push; PR; CI; merge solo con
  CI verde; tag `v0.6.0`.
- Engram + `codegraph sync -q .`.

## Orden de despliegue
Migración (aditiva) ANTES que el cliente. Aplicarla en producción es una acción aparte que exige tu "dale" explícito y, hoy, el
conector de Supabase no tiene permiso en esta sesión: el cliente puede publicarse sin riesgo (sin el disparador se comporta como antes);
la migración queda lista y probada para aplicarla cuando se restablezca el acceso. Antes de aplicarla conviene medir la deriva
actual (consulta de solo lectura incluida en la bitácora) para saber qué combos tienen recargo sobre la suma.

## Verificación de punta a punta
1. `psql` en `papuenvios_test`: aplicar la migración y correr `npx vitest run --config src/tests/concurrency/vitest.config.js
   src/tests/concurrency/comboPriceFollowsProducts.test.js` (más los suites de combos existentes: sin regresiones; los 11 fallos
   preexistentes no relacionados deben seguir igual).
2. `npm run lint`, `npx vitest run` (suite completa) y `npm run build`.
3. Stack local de e2e (`papuenvios-e2e-run`, 56321/56322): migración + siembra `scripts/local-combo-demo-seed.sql`, app compilada contra
   ese backend, administrador local: cambiar el precio de un producto desde Inventario y comprobar que el precio del combo cambia en
   la pestaña Combos (admin) y en el catálogo público/carrito, y que el aviso dice cuántos combos se actualizaron.
4. Tras el merge: CI verde, deploy Ready, verificación en producción de solo lectura (sin cambiar precios reales).

---
## Enmiendas durante la ejecución (decisiones documentadas)
1. **`computeComboPricing` NO prioriza el valor guardado por defecto.** El formulario de edición hace `{...combo}` y por tanto
   lleva `baseTotalPrice`; priorizarlo congelaría la vista previa al agregar/quitar productos. Se añadió la opción
   `useStoredBase` (por defecto `false`) y solo las tarjetas de combos guardados la activan. Test: `VendorCombosTab.storedPrice.test.jsx`.
2. **El aviso al guardar un producto usa el payload realmente enviado** (`basePrice` definido y moneda igual a la original), no la moneda
   del formulario: al guardar, un producto en moneda no base se convierte a la base, el disparador no propaga ese cambio y el aviso
   mentiría.
3. **Orden de refresco:** productos primero y luego combos (`refreshCombos` calcula problemas de stock con los productos ya cargados).
4. **Análisis de impacto (sin cambios necesarios):** escritores de `base_total_price` = crear/editar combo (cliente), repricing masivo
   (protegido con `app.catalog_reprice`) y el nuevo disparador; no hay funciones de borde ni otros SQL que lo toquen. Carrito:
   `refreshCartFromCatalog` ya reajusta contra `final_price` vivo. Pedidos: `order_items` guarda el precio pagado y el guard
   `below_floor` solo valida inserciones nuevas. Caché pública: `withCatalogInvalidation` en `updateProduct`, TTL 60 s para visitantes.
   Otros disparadores: `products_cost_cup_sync` (solo anula `cost_cup`, compatible) y `products_deactivate_combos` (otra columna).
5. **Principios:** DRY: la regla de precio vive solo en el disparador, el cliente no la replica (las funciones del cliente que suman
   componentes son del flujo de escritura/edición y quedan como estaban). SRP: el disparador hace una sola cosa. KISS: un parámetro
   booleano en lugar de funciones paralelas; delta en lugar de sincronización bidireccional. OCP: una futura fuente de precios
   (p. ej. otro repricing) se excluye con el mismo guard `app.catalog_reprice`, sin tocar el disparador.
