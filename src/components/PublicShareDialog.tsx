import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Copy, Link2, RotateCw, Trash2 } from "lucide-react";
import { toast } from "sonner";

const makeToken = () => {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};

const publicAppOrigin = () => {
  const configured = String(import.meta.env.VITE_PUBLIC_APP_URL || "").trim().replace(/\/$/, "");
  if (configured) return configured;
  const host = window.location.hostname;
  // O domínio de preview do Lovable é protegido pelo auth bridge e não deve
  // ser distribuído como link público. A produção oficial é aberta a anônimos.
  if (host.endsWith(".lovableproject.com") || host === "lovable.dev") return "https://lclplan.com.br";
  return window.location.origin;
};

type LinkRow = { id: string; created_at: string; expires_at: string | null; revoked_at: string | null; access_count: number };

export function PublicShareDialog({ orcamentoId, label, open, onClose }: { orcamentoId: string; label: string; open: boolean; onClose: () => void }) {
  const [links, setLinks] = useState<LinkRow[]>([]);
  const [expiration, setExpiration] = useState("30");
  const [busy, setBusy] = useState(false);
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const db = supabase as any;

  const load = useCallback(async () => {
    if (!open) return;
    const { data, error } = await db.rpc("listar_links_publicos_orcamento", { p_orcamento_id: orcamentoId });
    if (error) toast.error("Não foi possível carregar os links públicos.");
    setLinks((data ?? []) as LinkRow[]);
  }, [db, open, orcamentoId]);
  useEffect(() => { setCreatedUrl(null); void load(); }, [load]);

  const create = async () => {
    setBusy(true);
    const token = makeToken();
    const expiresAt = expiration === "never" ? null : new Date(Date.now() + Number(expiration) * 86400000).toISOString();
    const { error } = await db.rpc("criar_link_publico_orcamento", { p_orcamento_id: orcamentoId, p_token: token, p_expires_at: expiresAt });
    setBusy(false);
    if (error) return toast.error(error.message);
    const url = `${publicAppOrigin()}/orcamento-publico/${token}`;
    setCreatedUrl(url);
    await navigator.clipboard?.writeText(url);
    toast.success("Link público criado e copiado.");
    void load();
  };

  const revoke = async (id: string) => {
    if (!confirm("Revogar este link? Quem o possui perderá o acesso imediatamente.")) return;
    const { error } = await db.rpc("revogar_link_publico_orcamento", { p_link_id: id });
    if (error) return toast.error(error.message);
    toast.success("Link revogado.");
    void load();
  };

  const active = links.find((link) => !link.revoked_at && (!link.expires_at || new Date(link.expires_at) > new Date()));
  return (
    <Dialog open={open} onOpenChange={(value) => { if (!value) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Link público de visualização</DialogTitle>
          <DialogDescription>{label}. O acesso é somente leitura e limitado a este orçamento.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {createdUrl && <div className="rounded-md border bg-muted/40 p-3 text-sm break-all"><div className="font-medium mb-1">Novo link (copiado para a área de transferência)</div>{createdUrl}</div>}
          <div className="flex items-end gap-2">
            <div className="flex-1"><label className="text-sm font-medium">Validade</label><Select value={expiration} onValueChange={setExpiration}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="7">7 dias</SelectItem><SelectItem value="30">30 dias</SelectItem><SelectItem value="90">90 dias</SelectItem><SelectItem value="never">Sem expiração</SelectItem></SelectContent></Select></div>
            <Button onClick={create} disabled={busy}><RotateCw className="mr-2 size-4" />{active ? "Gerar novo link" : "Gerar link"}</Button>
          </div>
          {active && <div className="rounded-md border p-3 text-sm"><div className="flex items-center gap-2 font-medium"><Link2 className="size-4 text-primary" />Link ativo</div><p className="mt-1 text-muted-foreground">Criado em {new Date(active.created_at).toLocaleString("pt-BR")} · {active.access_count} acesso(s). Gerar um novo link revoga este automaticamente.</p><Button variant="destructive" size="sm" className="mt-3" onClick={() => revoke(active.id)}><Trash2 className="mr-2 size-4" />Revogar acesso</Button></div>}
          {createdUrl && <Button variant="outline" className="w-full" onClick={() => { void navigator.clipboard?.writeText(createdUrl); toast.success("Link copiado."); }}><Copy className="mr-2 size-4" />Copiar link novamente</Button>}
        </div>
        <DialogFooter><p className="text-xs text-muted-foreground mr-auto">Não compartilhe o link em locais públicos se o orçamento contiver informações sensíveis.</p><Button variant="outline" onClick={onClose}>Fechar</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
