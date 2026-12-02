-- A função somente lê o catálogo e os preços históricos para calcular o custo.
-- SECURITY DEFINER é necessário porque o cálculo percorre várias tabelas protegidas
-- por RLS; a função não concede INSERT, UPDATE ou DELETE.
-- Aplicar após as migrations 20261202 e a migration 0022 do endurecimento do cálculo.

ALTER FUNCTION public.calcular_custo_composicao(text, text, text, text, text)
  SECURITY DEFINER;

ALTER FUNCTION public.calcular_custo_composicao(text, text, text, text, text)
  SET search_path = public;

REVOKE ALL ON FUNCTION public.calcular_custo_composicao(text, text, text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calcular_custo_composicao(text, text, text, text, text)
  TO authenticated, service_role;
