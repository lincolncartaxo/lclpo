-- LclPlan — links públicos de orçamento (aplicar manualmente no SQL Editor do Supabase)
-- Segurança: o token bruto nunca é persistido; somente SHA-256 é armazenado.
-- Não concede SELECT anônimo às tabelas empresariais.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.orcamento_public_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  orcamento_id uuid NOT NULL REFERENCES public.orcamentos(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES public.empresas(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_accessed_at timestamptz,
  access_count bigint NOT NULL DEFAULT 0,
  CONSTRAINT orcamento_public_links_expiracao_valida CHECK (expires_at IS NULL OR expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS orcamento_public_links_orcamento_idx
  ON public.orcamento_public_links (orcamento_id);
CREATE UNIQUE INDEX IF NOT EXISTS orcamento_public_links_um_ativo_por_orcamento_idx
  ON public.orcamento_public_links (orcamento_id)
  WHERE revoked_at IS NULL;

ALTER TABLE public.orcamento_public_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.orcamento_public_links FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.orcamento_public_links TO authenticated;

DROP POLICY IF EXISTS "links públicos do próprio orçamento" ON public.orcamento_public_links;
CREATE POLICY "links públicos do próprio orçamento"
  ON public.orcamento_public_links FOR ALL TO authenticated
  USING (
    created_by = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.orcamentos o
      WHERE o.id = orcamento_id
        AND (
          (o.organization_id IS NOT NULL AND public.is_organization_member(o.organization_id))
          OR (o.organization_id IS NULL AND o.user_id = auth.uid())
        )
    )
  )
  WITH CHECK (created_by = auth.uid());

CREATE OR REPLACE FUNCTION public.criar_link_publico_orcamento(
  p_orcamento_id uuid,
  p_token text,
  p_expires_at timestamptz DEFAULT NULL
)
RETURNS TABLE (id uuid, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_orc public.orcamentos%ROWTYPE;
  v_id uuid;
  v_expires_at timestamptz;
  v_org uuid;
BEGIN
  IF p_token IS NULL OR length(p_token) < 32 THEN
    RAISE EXCEPTION 'Token inválido';
  END IF;
  SELECT * INTO v_orc FROM public.orcamentos WHERE id = p_orcamento_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Orçamento não encontrado'; END IF;
  IF v_orc.organization_id IS NOT NULL THEN v_org := v_orc.organization_id; END IF;
  IF NOT (
    (v_orc.organization_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.organization_members m
      WHERE m.organization_id = v_orc.organization_id AND m.user_id = auth.uid() AND m.role IN ('owner','admin')
    ))
    OR (v_orc.organization_id IS NULL AND v_orc.user_id = auth.uid())
  ) THEN
    RAISE EXCEPTION 'Somente o proprietário ou administrador pode criar link público';
  END IF;
  UPDATE public.orcamento_public_links
    SET revoked_at = now()
    WHERE orcamento_id = p_orcamento_id AND revoked_at IS NULL;
  INSERT INTO public.orcamento_public_links (orcamento_id, organization_id, token_hash, created_by, expires_at)
  VALUES (p_orcamento_id, v_org, encode(digest(p_token, 'sha256'), 'hex'), auth.uid(), p_expires_at)
  RETURNING orcamento_public_links.id, orcamento_public_links.expires_at INTO v_id, v_expires_at;
  id := v_id;
  expires_at := v_expires_at;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.criar_link_publico_orcamento(uuid,text,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.criar_link_publico_orcamento(uuid,text,timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.listar_links_publicos_orcamento(p_orcamento_id uuid)
RETURNS TABLE (id uuid, created_at timestamptz, expires_at timestamptz, revoked_at timestamptz, last_accessed_at timestamptz, access_count bigint)
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  SELECT l.id, l.created_at, l.expires_at, l.revoked_at, l.last_accessed_at, l.access_count
  FROM public.orcamento_public_links l
  JOIN public.orcamentos o ON o.id = l.orcamento_id
  WHERE l.orcamento_id = p_orcamento_id
    AND (
      (o.organization_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.organization_members m WHERE m.organization_id=o.organization_id AND m.user_id=auth.uid() AND m.role IN ('owner','admin')))
      OR (o.organization_id IS NULL AND o.user_id=auth.uid())
    )
  ORDER BY l.created_at DESC;
$$;
REVOKE ALL ON FUNCTION public.listar_links_publicos_orcamento(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.listar_links_publicos_orcamento(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.revogar_link_publico_orcamento(p_link_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  UPDATE public.orcamento_public_links l
  SET revoked_at = COALESCE(revoked_at, now())
  FROM public.orcamentos o
  WHERE l.id = p_link_id AND o.id = l.orcamento_id
    AND (
      (o.organization_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.organization_members m WHERE m.organization_id=o.organization_id AND m.user_id=auth.uid() AND m.role IN ('owner','admin')))
      OR (o.organization_id IS NULL AND o.user_id=auth.uid())
    );
  IF NOT FOUND THEN RAISE EXCEPTION 'Link não encontrado ou sem permissão'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.revogar_link_publico_orcamento(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revogar_link_publico_orcamento(uuid) TO authenticated;

-- Única entrada anônima. O retorno é um pacote agregado e não contém IDs de organização,
-- usuário, fornecedores, propostas, cotações ou demais dados empresariais.
CREATE OR REPLACE FUNCTION public.obter_orcamento_publico(p_token text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_link public.orcamento_public_links%ROWTYPE;
  v_orc jsonb;
  v_items jsonb;
  v_bdis jsonb;
  v_cronograma jsonb;
BEGIN
  SELECT * INTO v_link
  FROM public.orcamento_public_links
  WHERE token_hash = encode(digest(COALESCE(p_token, ''), 'sha256'), 'hex')
    AND revoked_at IS NULL
    AND (expires_at IS NULL OR expires_at > now());
  IF NOT FOUND THEN RAISE EXCEPTION 'Link inválido, revogado ou expirado'; END IF;

  SELECT to_jsonb(x) - 'id' - 'user_id' - 'organization_id' INTO v_orc
  FROM (
    SELECT o.nome, o.objeto, o.contrato, o.orgao, o.municipio, o.uf, o.engenheiro, o.crea,
           o.ref_precos, o.encargos_pct, o.encargos_modalidade, o.encargos_sociais, o.bdi_pct,
           o.contrapartida_pct, o.cronograma_meses, o.status
    FROM public.orcamentos o WHERE o.id = v_link.orcamento_id
  ) x;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.ordem), '[]'::jsonb) INTO v_items
  FROM (
    SELECT i.ordem, i.etapa, i.item, i.fonte, i.codigo, i.descricao, i.unidade,
           i.quantidade, i.preco_unitario, i.memoria, i.bdi_id, i.desconto_licitacao
    FROM public.orcamento_itens i WHERE i.orcamento_id = v_link.orcamento_id
  ) x;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at), '[]'::jsonb) INTO v_bdis
  FROM (
    SELECT b.id, b.nome, b.bdi_pct, b.created_at
    FROM public.orcamento_bdis b WHERE b.orcamento_id = v_link.orcamento_id
  ) x;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.etapa, x.mes), '[]'::jsonb) INTO v_cronograma
  FROM (
    SELECT c.etapa, c.mes, c.percentual
    FROM public.orcamento_cronograma c WHERE c.orcamento_id = v_link.orcamento_id
  ) x;

  UPDATE public.orcamento_public_links
  SET last_accessed_at = now(), access_count = access_count + 1
  WHERE id = v_link.id;

  RETURN jsonb_build_object('orcamento', v_orc, 'itens', v_items, 'bdis', v_bdis, 'cronograma', v_cronograma);
END;
$$;
REVOKE ALL ON FUNCTION public.obter_orcamento_publico(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.obter_orcamento_publico(text) TO anon, authenticated;

COMMENT ON TABLE public.orcamento_public_links IS 'Links públicos revogáveis; token bruto nunca é armazenado.';
