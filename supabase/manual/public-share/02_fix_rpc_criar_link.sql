-- Correção da ambiguidade "column reference id is ambiguous".
-- Execute este arquivo no SQL Editor após 01_links_publicos_orcamento.sql.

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
  v_new_id uuid;
  v_new_expires_at timestamptz;
  v_org uuid;
BEGIN
  IF p_token IS NULL OR length(p_token) < 32 THEN
    RAISE EXCEPTION 'Token inválido';
  END IF;
  SELECT o.* INTO v_orc FROM public.orcamentos AS o WHERE o.id = p_orcamento_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Orçamento não encontrado'; END IF;
  IF v_orc.organization_id IS NOT NULL THEN v_org := v_orc.organization_id; END IF;
  IF NOT (
    (v_orc.organization_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.organization_members AS m
      WHERE m.organization_id = v_orc.organization_id
        AND m.user_id = auth.uid()
        AND m.role IN ('owner','admin')
    ))
    OR (v_orc.organization_id IS NULL AND v_orc.user_id = auth.uid())
  ) THEN
    RAISE EXCEPTION 'Somente o proprietário ou administrador pode criar link público';
  END IF;
  UPDATE public.orcamento_public_links AS l
  SET revoked_at = now()
  WHERE l.orcamento_id = p_orcamento_id AND l.revoked_at IS NULL;
  INSERT INTO public.orcamento_public_links (orcamento_id, organization_id, token_hash, created_by, expires_at)
  VALUES (p_orcamento_id, v_org, encode(digest(p_token, 'sha256'), 'hex'), auth.uid(), p_expires_at)
  RETURNING orcamento_public_links.id, orcamento_public_links.expires_at
  INTO v_new_id, v_new_expires_at;
  id := v_new_id;
  expires_at := v_new_expires_at;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.criar_link_publico_orcamento(uuid,text,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.criar_link_publico_orcamento(uuid,text,timestamptz) TO authenticated;
