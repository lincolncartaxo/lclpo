import { ShareDialog } from "@/components/ShareDialog";
import { PublicShareDialog } from "@/components/PublicShareDialog";
import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowLeft, Save, Plus, Search, Trash2, FileDown, Layers, Pencil } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { consultarPropostaTG, enviarPOTransferegov } from "@/lib/transferegov.functions";
import { fmtBRL, fmtPct, fmtNum } from "@/lib/format";
import { ImportExcelDialog } from "@/components/ImportExcelDialog";
import { PleStructureTab } from "@/components/PleStructureTab";
import { trunc2, budgetItemTotal } from "@/lib/budget-calculations";
import { pageMetadata } from "@/lib/route-metadata";
import { MeasurementsTab } from "@/components/MeasurementsTab";
import { discountedPrice } from "@/lib/contract-calculations";

/* ---------- HELPERS COMPARTILHADOS ---------- */
// Regra SINAPI: truncar cada subtotal para centavos antes de somar as linhas.

const prefixOf = (s: string) => {
  const m = (s || "").trim().match(/^([0-9]+(?:\.[0-9]+)*)/);
  return m ? m[1] : "";
};

const searchKeywords = (value: string) => value.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9_/-]+/g) ?? [];
const FONTES_ALL = ["SINAPI", "DER", "SICRO3", "SBC", "ORSE", "PRÓPRIA", "Outras"];

const splitEtapaLabel = (label: string) => {
  const value = label.trim();
  const match = value.match(/^([0-9]+(?:\.[0-9]+)*)(?:\s*[-–—:]\s*|\s+)?(.*)$/);
  return match ? { item: match[1], descricao: match[2].trim() } : { item: "", descricao: value };
};

const isMemoryStageRow = (row: (string | number)[]) =>
  (String(row[0] ?? "").trim() !== "" || String(row[1] ?? "").trim() !== "") &&
  row.slice(2).every(value => String(value ?? "").trim() === "");

/** Compara códigos hierárquicos numericamente: "1" < "1.2" < "1.10" < "2". */
const cmpCode = (a: string, b: string) => {
  const pa = (a || "").split(".").map(n => parseInt(n, 10));
  const pb = (b || "").split(".").map(n => parseInt(n, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i]; const y = pb[i];
    if (isNaN(x) && isNaN(y)) continue;
    if (isNaN(x)) return -1;
    if (isNaN(y)) return 1;
    if (x !== y) return x - y;
  }
  return 0;
};

function useEtapasExtra(orcId: string) {
  const key = `orc_etapas_${orcId}`;
  const [etapasExtra, setEtapasExtra] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try { return JSON.parse(window.localStorage.getItem(key) || "[]"); } catch { return []; }
  });

  // Hydrate from Database (Cronograma) to prevent stages from disappearing across devices/logins
  useEffect(() => {
    (async () => {
      const { data, error } = await supabase.from("orcamento_cronograma").select("etapa").eq("orcamento_id", orcId);
      // O banco é a fonte oficial. Não fazer merge com o localStorage: isso
      // fazia uma etapa excluída em outra conta reaparecer indefinidamente.
      if (!error) setEtapasExtra(Array.from(new Set((data ?? []).map(r => r.etapa).filter(Boolean))));
    })();
  }, [orcId]);

  useEffect(() => {
    if (typeof window !== "undefined") window.localStorage.setItem(key, JSON.stringify(etapasExtra));
  }, [etapasExtra, key]);
  return [etapasExtra, setEtapasExtra] as const;
}

async function persistEtapaMarkers(orcamentoId: string, etapas: string[]) {
  const values = Array.from(new Set(etapas.map(e => e.trim()).filter(Boolean)))
    .map(etapa => ({ orcamento_id: orcamentoId, etapa, mes: 1, percentual: 0 }));
  if (!values.length) return null;
  const { error } = await supabase.from("orcamento_cronograma").upsert(values, { onConflict: "orcamento_id,etapa,mes" });
  return error;
}

/** Agrupa itens nas etapas casando o prefixo do código do item com o prefixo da etapa.
 *  Ordena etapas e itens hierarquicamente (1 → 1.2 → 1.10 → 2). */
function groupItemsByEtapa(items: Item[], etapas: string[], drafts: Record<string,string> = {}) {
  const etapasInfo = etapas.map(e => ({ etapa: e, label: drafts[e] ?? e, pfx: prefixOf(drafts[e] ?? e) }));
  const etapasPfx = etapasInfo
    .filter(x => x.pfx)
    .sort((a, b) => b.pfx.length - a.pfx.length);
  // ordena etapas por prefixo numérico para inserção
  const etapasOrdenadas = [...etapasInfo].sort((a, b) => {
    if (a.pfx && b.pfx) return cmpCode(a.pfx, b.pfx);
    if (a.pfx) return -1;
    if (b.pfx) return 1;
    return a.label.localeCompare(b.label);
  });
  const map: Record<string, { label: string; list: Item[] }> = {};
  etapasOrdenadas.forEach(e => { map[e.etapa] = { label: e.label, list: [] }; });
  items.forEach(i => {
    // Quando o item possui uma etapa explícita (informada na importação ou
    // editada na planilha), ela é a fonte oficial. O prefixo do código fica
    // apenas como fallback para itens antigos sem essa associação.
    const etapaExplicita = String(i.etapa ?? "").trim();
    const explicitMatch = etapasInfo.find(e => e.etapa.trim() === etapaExplicita || e.label.trim() === etapaExplicita);
    if (explicitMatch) {
      map[explicitMatch.etapa].list.push(i);
      return;
    }
    const code = (i.item || "").trim();
    const match = etapasPfx.find(({ pfx }) => code === pfx || code.startsWith(pfx + "."));
    const k = match ? match.etapa : "Sem etapa";
    (map[k] ??= { label: "Sem etapa", list: [] }).list.push(i);
  });
  // ordena itens dentro de cada etapa
  Object.values(map).forEach(g => {
    g.list.sort((a, b) => cmpCode((a.item || "").trim(), (b.item || "").trim()));
  });
  return map;
}

function hasSubetapas(groups: Record<string, { label: string; list: Item[] }>, etapa: string) {
  const prefix = prefixOf(groups[etapa]?.label ?? "");
  if (!prefix) return false;
  return Object.entries(groups).some(([key, group]) => {
    if (key === etapa) return false;
    const childPrefix = prefixOf(group.label);
    return childPrefix.startsWith(`${prefix}.`);
  });
}

export const Route = createFileRoute("/_authenticated/orcamento/$id")({
  head: () => pageMetadata("Editor de Orçamento", "Elabore a planilha orçamentária, BDI, cronograma e relatórios de obras no LclPlan."),
  component: Editor,
});

type Orc = any;
type Item = {
  id: string; orcamento_id: string; ordem: number;
  etapa: string | null; item: string | null; fonte: string | null;
  codigo: string | null; descricao: string; unidade: string | null;
  quantidade: number; preco_unitario: number;
  cotacao_id?: string | null;
  evento_id?: string | null;
  memoria?: any[];
  bdi_id?: string | null;
  desconto_licitacao?: number;
  uf_precos?: string | null;
};

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

function totalEtapaComDescendentes(
  groups: Record<string, { label: string; list: Item[] }>,
  etapa: string,
) {
  const group = groups[etapa];
  if (!group) return 0;
  const prefix = prefixOf(group.label);
  const stageItems = prefix
    ? Object.values(groups)
        .filter(candidate => {
          const candidatePrefix = prefixOf(candidate.label);
          return candidatePrefix === prefix || candidatePrefix.startsWith(`${prefix}.`);
        })
        .flatMap(candidate => candidate.list)
    : group.list;
  return stageItems.reduce((sum, item) => sum + Number(item.quantidade) * Number(item.preco_unitario), 0);
}

const UFS = ["AC","AL","AM","AP","BA","CE","DF","ES","GO","MA","MG","MS","MT","PA","PB","PE","PI","PR","RJ","RN","RO","RR","RS","SC","SE","SP","TO"];
const priceUfOf = (orc: any) => String(orc?.uf_precos || orc?.uf || "BR").trim().toUpperCase();
function parseRef(ref: string | null | undefined): { fonte: string | null; mes: string | null } {
  if (!ref || !ref.includes("|")) return { fonte: null, mes: null };
  const parts = ref.split("|");
  return { fonte: parts[0], mes: parts[1] };
}
function fmtRef(ref: string | null | undefined) {
  const p = parseRef(ref);
  if (!p.fonte || !p.mes) return ref ?? "—";
  const parts = p.mes.split("-");
  return parts.length >= 2 ? `${p.fonte} | ${parts[1]}/${parts[0]}` : `${p.fonte} | ${p.mes}`;
}

type PriceFallbackItem = { id: string; fonte: string; codigo: string; descricao?: string | null; precoAnterior: number };

async function recalculateBudgetPrices(orcamentoId: string, regime: string, uf: string | null, mesRef: string | null = null): Promise<PriceFallbackItem[]> {
  const { data: items } = await (supabase as any)
    .from("orcamento_itens")
    .select("id,fonte,codigo,descricao,preco_unitario,uf_precos")
    .eq("orcamento_id", orcamentoId)
    .not("codigo", "is", null);
  const fallback: PriceFallbackItem[] = [];
  await Promise.all((items ?? []).map(async (item: any) => {
    if (!item.fonte || !item.codigo) return;
    const { data, error } = await supabase.rpc("calcular_custo_composicao", {
      p_fonte: item.fonte,
      p_codigo: item.codigo,
      p_uf: String((item as any).uf_precos || uf || "PB").trim(),
      p_mes_ref: mesRef ?? "",
      p_regime: regime,
    });
    const price = Number(data);
    if (!error && Number.isFinite(price) && price > 0) {
      await supabase.from("orcamento_itens").update({ preco_unitario: price }).eq("id", item.id);
    } else {
      fallback.push({
        id: item.id,
        fonte: String(item.fonte),
        codigo: String(item.codigo),
        descricao: item.descricao,
        precoAnterior: Number(item.preco_unitario) || 0,
      });
    }
  }));
  return fallback;
}

function Editor() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const [orc, setOrc] = useState<Orc | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [bdis, setBdis] = useState<BdiProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const tabKey = `orc_tab_${id}`;
  const [tab, setTabState] = useState<string>(() => {
    if (typeof window === "undefined") return "capa";
    return window.localStorage.getItem(tabKey) || "capa";
  });
  const setTab = (v: string) => {
    setTabState(v);
    if (typeof window !== "undefined") window.localStorage.setItem(tabKey, v);
  };

  const [shareOpen, setShareOpen] = useState(false);
  const [publicShareOpen, setPublicShareOpen] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    const { data: o } = await supabase.from("orcamentos").select("*").eq("id", id).single();
    const { data: it } = await supabase.from("orcamento_itens").select("*").eq("orcamento_id", id).order("ordem");
    const { data: bdiRows } = await (supabase as any).from("orcamento_bdis").select("*").eq("orcamento_id", id).order("created_at");
    setOrc(o); setItems((it ?? []) as Item[]); setBdis((bdiRows ?? []) as BdiProfile[]); setLoading(false);
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  if (loading || !orc) return <div className="p-8 text-muted-foreground">Carregando…</div>;

  const subtotal = items.reduce((s, i) => s + Number(i.quantidade) * Number(i.preco_unitario), 0);
  const totalEncargos = subtotal * Number(orc.encargos_pct);
  const totalComBdi = items.reduce((s, item) => {
    const bdiPct = Number(bdis.find((bdi) => bdi.id === item.bdi_id)?.bdi_pct ?? orc.bdi_pct ?? 0);
    return s + budgetItemTotal(Number(item.quantidade), Number(item.preco_unitario), bdiPct);
  }, 0);

  return (
    <div>
      <header className="border-b bg-card sticky top-0 z-10">
        <div className="px-6 py-3 flex items-center gap-4">
          <Link to="/dashboard"><Button variant="ghost" size="sm"><ArrowLeft className="size-4 mr-1" /> Voltar</Button></Link>
          <div className="flex-1">
            <h1 className="font-semibold">{orc.nome}</h1>
            <p className="text-xs text-muted-foreground">{orc.municipio || "—"} · {orc.orgao || "—"}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setShareOpen(true)}>Compartilhar</Button>
          <Button variant="outline" size="sm" onClick={() => setPublicShareOpen(true)}>Link público</Button>
          <ShareDialog target={shareOpen ? { kind: "orcamento", id, label: orc.nome } : null} onClose={() => setShareOpen(false)} />
          <PublicShareDialog orcamentoId={id} label={orc.nome} open={publicShareOpen} onClose={() => setPublicShareOpen(false)} />
          <div className="text-right">
            <div className="text-xs text-muted-foreground">Total c/ BDI</div>
            <div className="text-lg font-semibold">{fmtBRL(totalComBdi)}</div>
          </div>
        </div>
      </header>

      <div className="p-6">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="flex-wrap h-auto">
            <TabsTrigger value="capa">Dados Gerais</TabsTrigger>
            <TabsTrigger value="encargos">Encargos</TabsTrigger>
            <TabsTrigger value="bdi">BDI</TabsTrigger>
            <TabsTrigger value="planilha">Planilha Orçamentária</TabsTrigger>
            <TabsTrigger value="memoria">Memória de Cálculo</TabsTrigger>
            <TabsTrigger value="resumo">Resumo</TabsTrigger>
            <TabsTrigger value="cronograma">Cronograma F/F</TabsTrigger>
            {orc.interesse_transferegov && <TabsTrigger value="ple">Transferegov (PLE/BM)</TabsTrigger>}
            {orc.interesse_licitacao && <TabsTrigger value="licitacao">Licitação</TabsTrigger>}
            {orc.interesse_licitacao && <TabsTrigger value="medicoes">Medições</TabsTrigger>}
            <TabsTrigger value="abc">Curva ABC</TabsTrigger>
            <TabsTrigger value="qci">QCI</TabsTrigger>
            <TabsTrigger value="relatorio">Relatório</TabsTrigger>
          </TabsList>

          <TabsContent value="capa"><CapaTab orc={orc} onSaved={load} /></TabsContent>
          <TabsContent value="encargos"><EncargosTab orc={orc} onSaved={load} /></TabsContent>
          <TabsContent value="bdi"><BdiTab orc={orc} onSaved={load} /></TabsContent>
          <TabsContent value="memoria"><MemoriaTab orcId={id} items={items} onItemUpdated={(itemId: string, patch: Partial<Item>) => setItems(current => current.map(item => item.id === itemId ? { ...item, ...patch } : item))} /></TabsContent>
          <TabsContent value="abc"><CurvaABCTab orcId={id} items={items} bdiPct={Number(orc.bdi_pct)} bdis={bdis} /></TabsContent>
          <TabsContent value="planilha"><PlanilhaTab orcId={id} items={items} reload={load} onItemUpdated={(itemId, patch) => setItems(current => current.map(item => item.id === itemId ? { ...item, ...patch } : item))} bdiPct={Number(orc.bdi_pct)} regime={orc.regime ?? "nao_desonerado"} uf={priceUfOf(orc)} refPrecos={orc.ref_precos ?? null} /></TabsContent>
          <TabsContent value="resumo"><ResumoTab orcId={id} items={items} subtotal={subtotal} totalEncargos={totalEncargos} totalComBdi={totalComBdi} orc={orc} /></TabsContent>
          <TabsContent value="cronograma"><CronogramaTab orcId={id} items={items} totalComBdi={totalComBdi} orc={orc} onSaved={load} /></TabsContent>
          {orc.interesse_transferegov && <TabsContent value="ple"><PleStructureTab orcId={id} items={items} /><RelatorioTab orc={orc} orcId={id} items={items} bdis={bdis} subtotal={subtotal} totalEncargos={totalEncargos} totalComBdi={totalComBdi} transferegovOnly /></TabsContent>}
          {orc.interesse_licitacao && <TabsContent value="licitacao"><LicitacaoTab orc={orc} orcId={id} items={items} bdis={bdis} subtotal={subtotal} totalComBdi={totalComBdi} /></TabsContent>}
          {orc.interesse_licitacao && <TabsContent value="medicoes"><MeasurementsTab orcId={id} items={items} name={orc.nome} /></TabsContent>}
          <TabsContent value="qci"><QciTab orcId={id} items={items} subtotal={subtotal} totalComBdi={totalComBdi} orc={orc} onSaved={load} /></TabsContent>
          <TabsContent value="relatorio"><RelatorioTab orc={orc} orcId={id} items={items} bdis={bdis} subtotal={subtotal} totalEncargos={totalEncargos} totalComBdi={totalComBdi} /></TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

/* ---------- CAPA ---------- */
function CapaTab({ orc, onSaved }: { orc: Orc; onSaved: () => void }) {
  const [f, setF] = useState({ ...orc, uf_precos: orc.uf_precos ?? orc.uf ?? "" });
  const [bases, setBases] = useState<{ fonte: string; mes_ref: string }[]>([]);
  useEffect(() => { setF((prev: Orc) => ({ ...prev, ...orc, uf_precos: orc.uf_precos ?? orc.uf ?? "" })); }, [orc.id, orc.uf, orc.uf_precos]);
  useEffect(() => {
    if (!f.uf_precos) { setBases([]); return; }
    supabase.rpc("listar_bases_precos" as any, { p_uf: f.uf_precos }).then(({ data }) => {
      const next = (data as any) ?? []; setBases(next);
      setF((prev: Orc) => ({ ...prev, ref_precos: prev.ref_precos && next.some((b: any) => `${b.fonte}|${b.mes_ref}` === prev.ref_precos) ? prev.ref_precos : (next[0] ? `${next[0].fonte}|${next[0].mes_ref}` : "") }));
    });
  }, [f.uf_precos]);
  const save = async () => {
    const updatePayload = {
      nome: f.nome, objeto: f.objeto, contrato: f.contrato, orgao: f.orgao,
      municipio: f.municipio ?? f.localizacao, uf: f.uf, uf_precos: f.uf_precos || null, engenheiro: f.engenheiro, crea: f.crea, ref_precos: f.ref_precos,
      regime: f.regime ?? "nao_desonerado",
      interesse_transferegov: !!f.interesse_transferegov,
      interesse_licitacao: !!f.interesse_licitacao,
    } as any;
    let { error } = await supabase.from("orcamentos").update(updatePayload).eq("id", orc.id);
    if (error && /uf_precos|schema cache/i.test(error.message)) {
      const { uf_precos: _ufPrecos, ...payloadCompat } = updatePayload;
      const retry = await supabase.from("orcamentos").update(payloadCompat).eq("id", orc.id);
      error = retry.error;
      if (!error) {
        toast.warning("Dados gerais salvos. Para persistir a UF da base de preços, aplique a migration 20261123_orcamento_uf_base_precos.sql no Supabase.", { duration: 10000 });
      }
    }
    if (error) return toast.error(error.message);
    const fallbacks = await recalculateBudgetPrices(orc.id, f.regime ?? "nao_desonerado", f.uf_precos || f.uf || null, parseRef(f.ref_precos).mes);
    if (fallbacks.length) {
      const preview = fallbacks.slice(0, 5).map(item => `${item.codigo} (${item.fonte})`).join(", ");
      const suffix = fallbacks.length > 5 ? ` e mais ${fallbacks.length - 5}` : "";
      toast.warning(`${fallbacks.length} item(ns) não possuem preço na nova Data Base. O preço anterior foi mantido: ${preview}${suffix}.`, { duration: 12000 });
    } else {
      toast.success("Dados Gerais salvos e preços atualizados");
    }
    onSaved();
  };
  return (
    <div className="mt-4 max-w-3xl space-y-4">
      <div className="grid md:grid-cols-2 gap-4">
        <Field label="Nome do Orçamento"><Input value={f.nome ?? ""} onChange={(e)=>setF({...f,nome:e.target.value})} /></Field>
        <Field label="Contrato"><Input value={f.contrato ?? ""} onChange={(e)=>setF({...f,contrato:e.target.value})} /></Field>
        <Field label="Município"><Input value={f.municipio ?? f.localizacao ?? ""} onChange={(e)=>setF({...f,municipio:e.target.value})} /></Field>
        <Field label="UF do empreendimento">
          <Select value={f.uf ?? ""} onValueChange={(v)=>setF({...f, uf: v})}>
            <SelectTrigger><SelectValue placeholder="Selecione o estado da obra" /></SelectTrigger>
            <SelectContent className="max-h-72">{UFS.map(u => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field label="Órgão / Concedente"><Input value={f.orgao ?? ""} onChange={(e)=>setF({...f,orgao:e.target.value})} /></Field>
        <Field label="UF da base de preços">
          <Select value={f.uf_precos ?? f.uf ?? ""} onValueChange={(v)=>setF({...f, uf_precos: v, ref_precos: null})}>
            <SelectTrigger><SelectValue placeholder={f.uf ? "Usar a UF do empreendimento" : "Selecione a UF da base"} /></SelectTrigger>
            <SelectContent className="max-h-72">{UFS.map(u => <SelectItem key={u} value={u}>{u}{u === f.uf ? " — empreendimento" : ""}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field label="Base de Preços (Referência)">
          <Select value={f.ref_precos || ""} onValueChange={(v)=>setF({...f, ref_precos: v})} disabled={!f.uf_precos}>
            <SelectTrigger><SelectValue placeholder={f.uf_precos ? (bases.length ? "Selecione a base" : "Nenhuma base para esta UF") : "Selecione a UF da base primeiro"} /></SelectTrigger>
            <SelectContent className="max-h-72">{bases.map(b => { const v = `${b.fonte}|${String(b.mes_ref)}`; return <SelectItem key={v} value={v}>{fmtRef(v)}</SelectItem>; })}</SelectContent>
          </Select>
        </Field>
        <Field label="Engenheiro Responsável"><Input value={f.engenheiro ?? ""} onChange={(e)=>setF({...f,engenheiro:e.target.value})} /></Field>
        <Field label="CREA"><Input value={f.crea ?? ""} onChange={(e)=>setF({...f,crea:e.target.value})} /></Field>
        <Field label="Regime Tributário">
          <Select value={f.regime ?? "nao_desonerado"} onValueChange={(v)=>setF({...f, regime: v})}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="nao_desonerado">Não Desonerado</SelectItem>
              <SelectItem value="desonerado">Desonerado</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
      <Field label="Objeto"><Textarea rows={4} value={f.objeto ?? ""} onChange={(e)=>setF({...f,objeto:e.target.value})} /></Field>
      <label className="flex items-start gap-3 rounded-lg border p-4 cursor-pointer hover:bg-muted/30">
        <Checkbox checked={!!f.interesse_transferegov} onCheckedChange={(v) => setF({...f, interesse_transferegov: !!v})} />
        <span><span className="text-sm font-medium">Tenho interesse em enviar este orçamento ao Transferegov</span><br /><span className="text-xs text-muted-foreground">Ao ativar, a aba Transferegov (PLE/BM) ficará disponível neste orçamento.</span></span>
      </label>
      <label className="flex items-start gap-3 rounded-lg border p-4 cursor-pointer hover:bg-muted/30">
        <Checkbox checked={!!f.interesse_licitacao} onCheckedChange={(v) => setF({...f, interesse_licitacao: !!v})} />
        <span><span className="text-sm font-medium">Tenho interesse em utilizar o módulo de Licitação</span><br /><span className="text-xs text-muted-foreground">Ao ativar, a aba Licitação ficará disponível para aplicar o desconto da proposta vencedora.</span></span>
      </label>
      <Button onClick={save}><Save className="mr-2 size-4" />Salvar Dados Gerais</Button>
    </div>
  );
}

/* ---------- ENCARGOS ---------- */
type EncargoDetalhe = { item: string; descricao: string; grupo?: string; horista: number | string; mensalista: number | string };

const ENCARGOS_PADRAO: EncargoDetalhe[] = [
  { item: "A", descricao: "ENCARGOS SOCIAIS BÁSICOS", grupo: "A", horista: 0, mensalista: 0 },
  { item: "A-1", descricao: "INSS", horista: 20, mensalista: 20 },
  { item: "A-2", descricao: "SESI", horista: 1.5, mensalista: 1.5 },
  { item: "A-3", descricao: "SENAI", horista: 1, mensalista: 1 },
  { item: "A-4", descricao: "INCRA", horista: 0.2, mensalista: 0.2 },
  { item: "A-5", descricao: "SEBRAE", horista: 0.6, mensalista: 0.6 },
  { item: "A-6", descricao: "SALÁRIO EDUCAÇÃO", horista: 2.5, mensalista: 2.5 },
  { item: "A-7", descricao: "SEGURO CONTRA ACIDENTES DE TRABALHO", horista: 3, mensalista: 3 },
  { item: "A-8", descricao: "FGTS", horista: 8, mensalista: 8 },
  { item: "A-9", descricao: "SECONCI", horista: 0, mensalista: 0 },
  { item: "B", descricao: 'ENCARGOS SOCIAIS QUE RECEBEM AS INCIDÊNCIAS DE "A"', grupo: "B", horista: 0, mensalista: 0 },
  { item: "B-1", descricao: "REPOUSO SEMANAL REMUNERADO", horista: 17.9, mensalista: 0 },
  { item: "B-2", descricao: "FERIADOS", horista: 4.28, mensalista: 0 },
  { item: "B-3", descricao: "AUXILIO - ENFERMIDADE", horista: 0.9, mensalista: 0.67 },
  { item: "B-4", descricao: "13º SALARIO", horista: 11.13, mensalista: 8.31 },
  { item: "B-5", descricao: "LICENÇA PATERNIDADE", horista: 0.07, mensalista: 0.05 },
  { item: "B-6", descricao: "FALTAS JUSTIFICADAS", horista: 0.74, mensalista: 0.56 },
  { item: "B-7", descricao: "DIAS DE CHUVAS", horista: 2.21, mensalista: "-" },
  { item: "B-8", descricao: "AUXILIO ACIDENTE DE TRABALHO", horista: 0.03, mensalista: 0.02 },
  { item: "B-9", descricao: "FÉRIAS GOZADAS", horista: 12.67, mensalista: 9.46 },
  { item: "B-10", descricao: "SALÁRIO MATERNIDADE", horista: 0.04, mensalista: 0.03 },
  { item: "C", descricao: 'ENCARGOS SOCIAIS QUE NÃO RECEBEM AS INCIDÊNCIAS DE "A"', grupo: "C", horista: 0, mensalista: 0 },
  { item: "C-1", descricao: "AVISO PRÉVIO INDENIZADO", horista: 6.74, mensalista: 5.03 },
  { item: "C-2", descricao: "AVISO PRÉVIO TRABALHADO", horista: 0.17, mensalista: 0.13 },
  { item: "C-3", descricao: "FÉRIAS INDENIZADAS", horista: 2.08, mensalista: 1.55 },
  { item: "C-4", descricao: "DEPÓSITO RECISÃO SEM JUSTA CAUSA", horista: 2.87, mensalista: 2.15 },
  { item: "C-5", descricao: "INDENIZAÇÃO ADICIONAL", horista: 0.57, mensalista: 0.42 },
  { item: "D", descricao: "TAXAS DE REINCIDÊNCIAS DE UM GRUPO SOBRE O OUTRO", grupo: "D", horista: 0, mensalista: 0 },
  { item: "D-1", descricao: "REINCIDENCIA DE GRUPO A SOBRE GRUPO B", horista: 18.39, mensalista: 7.03 },
  { item: "D-2", descricao: "REINCIDENCIA DE GRUPO A SOBRE AVISO PRÉVIO TRABALHADO E REINCIDENCIA DO FGTS SOBRE AVISO PRÉVIO INDENIZADO", horista: 0.6, mensalista: 0.45 },
];

const encargoNumber = (value: number | string) => {
  const n = typeof value === "number" ? value : Number(String(value).replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};

const getEncargosDetalhes = (orc: any): EncargoDetalhe[] => {
  try {
    const saved = typeof orc.encargos_sociais === "string" ? JSON.parse(orc.encargos_sociais) : orc.encargos_sociais;
    return Array.isArray(saved) && saved.length ? saved : ENCARGOS_PADRAO.map(row => ({ ...row }));
  } catch { return ENCARGOS_PADRAO.map(row => ({ ...row })); }
};

const getEncargosTotais = (rows: EncargoDetalhe[]) => {
  const groups: Record<string, { horista: number; mensalista: number }> = {};
  for (const group of ["A", "B", "C", "D"]) {
    groups[group] = rows.filter(row => row.item.startsWith(`${group}-`)).reduce((sum, row) => ({
      horista: sum.horista + encargoNumber(row.horista), mensalista: sum.mensalista + encargoNumber(row.mensalista),
    }), { horista: 0, mensalista: 0 });
  }
  return { groups, geral: ["A", "B", "C", "D"].reduce((sum, group) => ({ horista: sum.horista + groups[group].horista, mensalista: sum.mensalista + groups[group].mensalista }), { horista: 0, mensalista: 0 }) };
};

function EncargosTab({ orc, onSaved }: { orc: Orc; onSaved: () => void }) {
  const [modalidade, setModalidade] = useState<"horista" | "mensalista">(orc.encargos_modalidade === "mensalista" ? "mensalista" : "horista");
  const [rows, setRows] = useState<EncargoDetalhe[]>(() => {
    if (!orc.encargos_sociais) return ENCARGOS_PADRAO.map(row => ({ ...row }));
    try {
      const saved = typeof orc.encargos_sociais === "string" ? JSON.parse(orc.encargos_sociais) : orc.encargos_sociais;
      return Array.isArray(saved) && saved.length ? saved : ENCARGOS_PADRAO.map(row => ({ ...row }));
    } catch { return ENCARGOS_PADRAO.map(row => ({ ...row })); }
  });
  useEffect(() => {
    setModalidade(orc.encargos_modalidade === "mensalista" ? "mensalista" : "horista");
    try {
      const saved = typeof orc.encargos_sociais === "string" ? JSON.parse(orc.encargos_sociais) : orc.encargos_sociais;
      setRows(Array.isArray(saved) && saved.length ? saved : ENCARGOS_PADRAO.map(row => ({ ...row })));
    } catch { setRows(ENCARGOS_PADRAO.map(row => ({ ...row }))); }
  }, [orc.id, orc.encargos_sociais, orc.encargos_modalidade]);
  const totals = useMemo(() => {
    const result: Record<string, { horista: number; mensalista: number }> = {};
    for (const group of ["A", "B", "C", "D"]) {
      result[group] = rows.filter(row => row.item.startsWith(`${group}-`)).reduce((sum, row) => ({
        horista: sum.horista + encargoNumber(row.horista), mensalista: sum.mensalista + encargoNumber(row.mensalista),
      }), { horista: 0, mensalista: 0 });
    }
    return { groups: result, geral: ["A", "B", "C", "D"].reduce((sum, group) => ({ horista: sum.horista + result[group].horista, mensalista: sum.mensalista + result[group].mensalista }), { horista: 0, mensalista: 0 }) };
  }, [rows]);
  const updateRow = (index: number, field: "horista" | "mensalista", value: string) => setRows(current => current.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: value === "-" ? "-" : value } : row));
  const save = async () => {
    const v = totals.geral[modalidade] / 100;
    const { error } = await (supabase as any).from("orcamentos").update({ encargos_pct: v, encargos_modalidade: modalidade, encargos_sociais: rows }).eq("id", orc.id);
    if (error) return toast.error(error.message);
    toast.success("Encargos atualizados"); onSaved();
  };
  return (
    <div className="mt-4 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><h2 className="text-lg font-semibold">ENCARGOS SOCIAIS</h2><p className="text-sm text-muted-foreground">Edite os coeficientes. Os grupos e o total geral são recalculados automaticamente.</p></div>
        <div className="flex items-end gap-3"><Field label="Modalidade aplicada"><Select value={modalidade} onValueChange={(value: "horista" | "mensalista") => setModalidade(value)}><SelectTrigger className="w-44"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="horista">Horista</SelectItem><SelectItem value="mensalista">Mensalista</SelectItem></SelectContent></Select></Field><Button onClick={save}><Save className="mr-2 size-4" />Salvar encargos</Button></div>
      </div>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-[760px] text-sm"><thead className="bg-primary text-primary-foreground"><tr><th className="p-2 text-left">Item</th><th className="p-2 text-left">Discriminação</th><th className="p-2 text-right">Horista (%)</th><th className="p-2 text-right">Mensalista (%)</th></tr></thead><tbody>
          {rows.map((row, index) => row.grupo ? <tr key={row.item} className="bg-slate-200 font-bold text-slate-800"><td className="p-2">{row.item}</td><td className="p-2">{row.descricao}</td><td className="p-2 text-right">{totals.groups[row.grupo].horista.toFixed(2).replace(".", ",")}</td><td className="p-2 text-right">{totals.groups[row.grupo].mensalista.toFixed(2).replace(".", ",")}</td></tr> : <tr key={row.item} className="border-t"><td className="p-2 font-medium">{row.item}</td><td className="p-2">{row.descricao}</td><td className="p-1 text-right"><Input className="ml-auto w-28 text-right" value={row.horista} onChange={event => updateRow(index, "horista", event.target.value)} /></td><td className="p-1 text-right"><Input className="ml-auto w-28 text-right" value={row.mensalista} onChange={event => updateRow(index, "mensalista", event.target.value)} /></td></tr>)}
          <tr className="border-t-2 bg-slate-300 font-bold"><td></td><td className="p-2">TOTAL GERAL</td><td className="p-2 text-right">{totals.geral.horista.toFixed(2).replace(".", ",")}</td><td className="p-2 text-right">{totals.geral.mensalista.toFixed(2).replace(".", ",")}</td></tr>
        </tbody></table>
      </div>
      <p className="text-xs text-muted-foreground">O percentual da modalidade selecionada ({modalidade === "horista" ? "Horista" : "Mensalista"}) será aplicado automaticamente ao orçamento: <strong>{totals.geral[modalidade].toFixed(2).replace(".", ",")}%</strong>.</p>
    </div>
  );
}

/* ---------- BDI ---------- */
type BdiProfile = {
  id: string; orcamento_id: string; nome: string; bdi_pct: number;
  bdi_ac: number; bdi_s: number; bdi_r: number; bdi_g: number; bdi_l: number; bdi_i: number;
  bdi_cf: number | null; bdi_pis: number | null; bdi_cofins: number | null;
  bdi_tax_inss: number | null; bdi_tax_estadual: number | null; bdi_iss: number | null;
};
type BdiForm = { ac: number | string; mi: number | string; l: number | string; cf: number | string; pis: number | string; cofins: number | string; inss: number | string; estadual: number | string; iss: number | string };
const bdiFormFrom = (b: Partial<BdiProfile>): BdiForm => ({
  ac: Number(b.bdi_ac ?? 5.5), mi: Number(b.bdi_s ?? 2.07) + Number(b.bdi_r ?? 0) + Number(b.bdi_g ?? 0), l: Number(b.bdi_l ?? 6.38),
  cf: Number(b.bdi_cf ?? 1.39), pis: Number(b.bdi_pis ?? 0.65), cofins: Number(b.bdi_cofins ?? 3),
  inss: Number(b.bdi_tax_inss ?? 0), estadual: Number(b.bdi_tax_estadual ?? 0), iss: Number(b.bdi_iss ?? 2.5),
});
function BdiTab({ orc, onSaved }: { orc: Orc; onSaved: () => void }) {
  const [profiles, setProfiles] = useState<BdiProfile[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState('BDI padrão');
  const [b, setB] = useState<BdiForm>(bdiFormFrom(orc));
  const load = useCallback(async (preferredId?: string) => {
    const { data, error } = await (supabase as any).from('orcamento_bdis').select('*').eq('orcamento_id', orc.id).order('created_at');
    if (error) return toast.error(`Não foi possível carregar os BDIs: ${error.message}`);
    const rows = (data ?? []) as BdiProfile[]; setProfiles(rows);
    const current = rows.find(x => x.id === preferredId) ?? rows[0];
    if (current) { setSelected(current.id); setName(current.nome); setB(bdiFormFrom(current)); }
  }, [orc.id]);
  useEffect(() => { void load(); }, [load]);
  const choose = (id: string) => { const row = profiles.find(x => x.id === id); if (!row) return; setSelected(id); setName(row.nome); setB(bdiFormFrom(row)); };
  const required = [b.ac,b.mi,b.l,b.cf,b.pis,b.cofins,b.inss,b.estadual,b.iss];
  const missing = required.some(v => v === '' || !Number.isFinite(Number(v)));
  const tributosTotal = Number(b.pis||0)+Number(b.cofins||0)+Number(b.inss||0)+Number(b.estadual||0)+Number(b.iss||0);
  const calc = missing || tributosTotal >= 100 || required.some(v => Number(v) < 0)
    ? null
    : ((1+Number(b.ac)/100+Number(b.mi)/100)*(1+Number(b.cf)/100)*(1+Number(b.l)/100)/(1-tributosTotal/100))-1;
  const updateValue = (key: keyof BdiForm, value: string) => setB(current => ({ ...current, [key]: value === '' ? '' : Number(value) }));
  const save = async () => {
    if (!name.trim()) return toast.error('Informe um nome para o BDI.');
    if (calc === null) return toast.error('Informe percentuais válidos; a soma dos tributos deve ser menor que 100%.');
    const payload = { orcamento_id: orc.id, nome: name.trim(), bdi_pct: Number(calc.toFixed(8)), bdi_ac:Number(b.ac), bdi_s:Number(b.mi), bdi_r:0, bdi_g:0, bdi_l:Number(b.l), bdi_i:tributosTotal, bdi_cf:Number(b.cf), bdi_pis:Number(b.pis), bdi_cofins:Number(b.cofins), bdi_tax_inss:Number(b.inss), bdi_tax_estadual:Number(b.estadual), bdi_iss:Number(b.iss) };
    const result = selected ? await (supabase as any).from('orcamento_bdis').update(payload).eq('id', selected) : await (supabase as any).from('orcamento_bdis').insert(payload);
    if (result.error) return toast.error(result.error.message);
    // Mantém o legado sincronizado e faz este perfil ser o BDI padrão do orçamento.
    await (supabase as any).from('orcamentos').update({
      bdi_pct: payload.bdi_pct, bdi_ac: payload.bdi_ac, bdi_s: payload.bdi_s, bdi_r: 0,
      bdi_g: 0, bdi_l: payload.bdi_l, bdi_i: payload.bdi_i, bdi_cf: payload.bdi_cf,
      bdi_pis: payload.bdi_pis, bdi_cofins: payload.bdi_cofins, bdi_tax_inss: payload.bdi_tax_inss,
      bdi_tax_estadual: payload.bdi_tax_estadual, bdi_iss: payload.bdi_iss,
    }).eq('id', orc.id);
    toast.success(`BDI “${name.trim()}” salvo (${fmtPct(calc)})`); await load(selected ?? undefined); await onSaved();
  };
  const novo = () => { setSelected(null); setName(`BDI ${profiles.length + 1}`); setB(bdiFormFrom(orc)); };
  const remove = async () => { if (!selected || profiles.length <= 1) return toast.error('O orçamento precisa ter pelo menos um BDI.'); if (!confirm('Excluir este perfil de BDI? Os itens vinculados ficarão com o BDI padrão.')) return; const { error } = await (supabase as any).from('orcamento_bdis').delete().eq('id', selected); if (error) return toast.error(error.message); setSelected(null); await load(); };
  return <div className="mt-4 max-w-3xl space-y-4">
    <div className="flex flex-wrap items-end gap-3"><Field label="BDI cadastrado"><Select value={selected ?? ''} onValueChange={choose}><SelectTrigger className="w-64"><SelectValue placeholder="Novo BDI" /></SelectTrigger><SelectContent>{profiles.map(x => <SelectItem key={x.id} value={x.id}>{x.nome} · {fmtPct(Number(x.bdi_pct))}</SelectItem>)}</SelectContent></Select></Field><Button variant="outline" onClick={novo}><Plus className="mr-2 size-4" />Novo BDI</Button>{selected && <Button variant="outline" className="text-destructive" onClick={remove}><Trash2 className="mr-2 size-4" />Excluir</Button>}</div>
    <p className="text-sm text-muted-foreground">Cadastre perfis diferentes e escolha o BDI aplicado em cada item na aba Planilha Orçamentária.</p>
    <Field label="Nome do BDI"><Input value={name} onChange={e => setName(e.target.value)} placeholder="Ex.: BDI obras públicas" /></Field>
    <div className="grid grid-cols-2 gap-3">{[['ac','AC - Administração Central (%)'],['mi','MI - Margem de Incerteza (%)'],['cf','CF - Custo Financeiro (%)'],['l','MC - Margem/Lucro (%)'],['pis','PIS - Tributo federal (%)'],['cofins','COFINS - Tributo federal (%)'],['inss','INSS - Tributo federal (%)'],['estadual','Tributos estaduais (%)'],['iss','ISS - Tributo municipal (%)']].map(([key,label]) => <Field key={key} label={label}><Input type="number" min="0" step="0.01" value={String(b[key as keyof BdiForm])} onChange={e => updateValue(key as keyof BdiForm,e.target.value)} /></Field>)}</div>
    <div className="rounded-lg border p-5 bg-secondary/40"><div className="text-sm text-muted-foreground">Tributos totais: {tributosTotal.toFixed(2).replace('.',',')}%</div><div className="text-sm text-muted-foreground mt-3">BDI calculado</div><div className="text-3xl font-bold">{calc === null ? 'Preencha todos os campos' : fmtPct(calc)}</div><Button className="mt-3" onClick={save} disabled={missing || calc === null}><Save className="mr-2 size-4" />Salvar BDI</Button></div>
  </div>;
}
/* ---------- COMPOSIÇÃO ---------- */
function ComposicaoTab({ items }: { items: Item[] }) {
  const linked = items.filter(i => i.fonte && i.codigo);
  return (
    <div className="mt-4">
      <p className="text-sm text-muted-foreground mb-3">Itens vinculados a composições referenciais (SINAPI/DER).</p>
      <div className="overflow-x-auto rounded border">
        <table className="budget-table">
          <thead><tr><th>Item</th><th>Fonte</th><th>Código</th><th>Descrição</th><th>Unid.</th><th className="num">Quant.</th><th className="num">Custo Unit.</th></tr></thead>
          <tbody>
            {linked.map(i=>(<tr key={i.id}><td>{i.item}</td><td>{i.fonte}</td><td>{i.codigo}</td><td>{i.descricao}</td><td>{i.unidade}</td><td className="num">{fmtNum(Number(i.quantidade),3)}</td><td className="num">{fmtBRL(Number(i.preco_unitario))}</td></tr>))}
            {linked.length===0 && <tr><td colSpan={7} className="text-center text-muted-foreground py-6">Nenhum item vinculado ainda.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------- PLANILHA LCLPLANMENTÁRIA ---------- */
function PlanilhaTab({ orcId, items, reload, onItemUpdated, bdiPct, regime, uf, refPrecos }: { orcId: string; items: Item[]; reload: () => void; onItemUpdated: (itemId: string, patch: Partial<Item>) => void; bdiPct: number; regime: string; uf: string | null; refPrecos: string | null }) {
  const [open, setOpen] = useState(false);
  const [openEtapa, setOpenEtapa] = useState(false);
  const [bdis, setBdis] = useState<BdiProfile[]>([]);
  useEffect(() => {
    (async () => {
      const { data, error } = await (supabase as any).from("orcamento_bdis").select("*").eq("orcamento_id", orcId).order("created_at");
      if (!error) setBdis((data ?? []) as BdiProfile[]);
    })();
  }, [orcId]);
  const bdiForItem = (item: Item) => bdis.find(b => b.id === item.bdi_id) ?? null;
  const itemBdiPct = (item: Item) => Number(bdiForItem(item)?.bdi_pct ?? bdiPct);
  const changeItemBdi = async (item: Item, value: string) => {
    const bdi_id = value === "__default__" ? null : value;
    await updateField(item.id, "bdi_id", bdi_id);
  };
  const [explodeRow, setExplodeRow] = useState<Item | null>(null);
  const [confirmItem, setConfirmItem] = useState<Item | null>(null);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [confirmEtapa, setConfirmEtapa] = useState<{ etapa: string; label: string; affected: Item[] } | null>(null);
  const [etapasExtra, setEtapasExtra] = useEtapasExtra(orcId);
  const [etapaDrafts, setEtapaDrafts] = useState<Record<string, string>>({});

  const etapasExistentes = useMemo(() => {
    const set = new Set<string>();
    items.forEach(i => { if (i.etapa) set.add(i.etapa); });
    etapasExtra.forEach(e => set.add(e));
    return Array.from(set);
  }, [items, etapasExtra]);

  const grouped = useMemo(
    () => groupItemsByEtapa(items, etapasExistentes, etapaDrafts),
    [items, etapasExistentes, etapaDrafts]
  );

  const total = items.reduce((s, i) => s + Number(i.quantidade) * Number(i.preco_unitario) * (1 + itemBdiPct(i)), 0);

  const updateField = async (id: string, field: string, value: any) => {
    const { error } = await (supabase.from("orcamento_itens") as any).update({ [field]: value }).eq("id", id);
    if (error) {
      toast.error(`Não foi possível salvar o campo: ${error.message}`);
      return;
    }
    onItemUpdated(id, { [field]: value } as Partial<Item>);
  };
  const remove = async (id: string) => {
    await supabase.from("orcamento_itens").delete().eq("id", id);
    reload();
  };

  const addEtapa = async (nome: string) => {
    const e = nome.trim();
    if (!e) return toast.error("Informe o nome da etapa");
    if (etapasExistentes.includes(e)) return toast.error("Etapa já existe");
    const error = await persistEtapaMarkers(orcId, [e]);
    if (error) return toast.error(`Não foi possível criar a etapa: ${error.message}`);
    setEtapasExtra(prev => [...prev, e]);
    toast.success("Etapa criada");
  };

  const totalItens = (list: Item[]) =>
    list.reduce((s, i) => s + Number(i.quantidade) * Number(i.preco_unitario) * (1 + itemBdiPct(i)), 0);

  const totalEtapa = (etapa: string, list: Item[]) => {
    const pfx = prefixOf(etapaDrafts[etapa] ?? etapa);
    if (!pfx) return totalItens(list);
    const descendentes = items.filter((item) => {
      const codigo = (item.item || "").trim();
      return codigo === pfx || codigo.startsWith(`${pfx}.`);
    });
    return totalItens(descendentes);
  };


  const renameEtapa = async (oldName: string, newName: string) => {
    const nn = newName.trim();
    if (!nn || nn === oldName) return;
    if (etapasExistentes.some(etapa => etapa !== oldName && etapa === nn)) return toast.error("Já existe uma etapa com esse nome");
    const [cronogramaResult, itemsResult] = await Promise.all([
      supabase.from("orcamento_cronograma").update({ etapa: nn }).eq("orcamento_id", orcId).eq("etapa", oldName),
      (supabase as any).from("orcamento_itens").update({ etapa: nn }).eq("orcamento_id", orcId).eq("etapa", oldName),
    ]);
    if (cronogramaResult.error || itemsResult.error) return toast.error(`Não foi possível renomear a etapa: ${(cronogramaResult.error || itemsResult.error)?.message}`);
    setEtapasExtra(prev => Array.from(new Set([...prev.filter(e => e !== oldName), nn])));
    setEtapaDrafts(prev => { const next = { ...prev }; delete next[oldName]; return next; });
    toast.success("Etapa renomeada");
    reload();
  };

  const askDeleteEtapa = (etapa: string, label: string) => {
    const pfx = prefixOf(label);
    const affected = pfx
      ? items.filter(i => { const c = (i.item||"").trim(); return i.etapa?.trim() === label.trim() || c === pfx || c.startsWith(pfx + "."); })
      : items.filter(i => i.etapa?.trim() === label.trim());
    setConfirmEtapa({ etapa, label, affected });
  };

  const doDeleteEtapa = async () => {
    if (!confirmEtapa) return;
    const { etapa, label, affected } = confirmEtapa;
    const rpcResult = await (supabase as any).rpc("excluir_etapa_orcamento", { p_orcamento_id: orcId, p_etapa: label });
    if (rpcResult.error) {
      const missingRpc = /function .*excluir_etapa_orcamento.*(does not exist|not found)|could not find the function/i.test(rpcResult.error.message ?? "");
      if (!missingRpc) return toast.error(rpcResult.error.message);
      const itemIds = affected.map(i => i.id);
      if (itemIds.length) {
        const { error } = await supabase.from("orcamento_itens").delete().in("id", itemIds);
        if (error) return toast.error(error.message);
      }
      const { error: cronogramaError } = await supabase.from("orcamento_cronograma").delete().eq("orcamento_id", orcId).in("etapa", Array.from(new Set([etapa, label])));
      if (cronogramaError) return toast.error(cronogramaError.message);
    }
    const names = new Set([etapa.trim(), label.trim()]);
    setEtapasExtra(prev => prev.filter(e => !names.has(e.trim())));
    setEtapaDrafts(prev => {
      const next = { ...prev };
      delete next[etapa];
      return next;
    });
    setConfirmEtapa(null);
    toast.success(`Etapa excluída${affected.length ? ` (${affected.length} item(ns))` : ""}`);
    reload();
  };

  return (
    <div className="mt-4">
      <div className="flex flex-wrap justify-between items-center gap-3 mb-3">
        <p className="text-sm text-muted-foreground">{items.length} itens · Total c/ BDI {fmtBRL(total)}</p>
        <div className="flex gap-2 items-center">
          <AddEtapaDialog open={openEtapa} setOpen={setOpenEtapa} onAdd={addEtapa} />
          <ImportExcelDialog orcId={orcId} regime={regime} uf={uf} mesRef={parseRef(refPrecos).mes} nextOrdem={items.length+1} onImported={reload}
            onEtapas={async (ns) => {
              const novas = ns.filter(n => !etapasExistentes.includes(n));
              const error = await persistEtapaMarkers(orcId, novas);
              if (error) throw new Error(`Não foi possível persistir as etapas importadas: ${error.message}`);
              setEtapasExtra(prev => Array.from(new Set([...prev, ...novas])));
            }} />
          <AddItemDialog orcId={orcId} open={editingItem ? true : open} setOpen={(value: boolean) => { if (editingItem) { if (!value) setEditingItem(null); } else setOpen(value); }} onAdded={reload} nextOrdem={items.length+1} regime={regime} uf={uf} refPrecos={refPrecos} editingItem={editingItem} />


        </div>
      </div>
      <div className="overflow-x-auto rounded border bg-card">
        <table className="budget-table">
          <thead><tr>
            <th style={{width:80}}>Item</th><th style={{width:80}}>Fonte</th><th style={{width:90}}>Código</th>
            <th>Descrição</th><th style={{width:60}}>Un.</th>
            <th className="num" style={{width:90}}>Quant.</th><th className="num" style={{width:110}}>Preço Unit.</th>
            <th className="num" style={{width:80}}>BDI</th><th className="num" style={{width:130}}>Preço Unit. c/ BDI</th>
            <th className="num" style={{width:130}}>Total</th><th style={{width:40}}></th>
          </tr></thead>
          <tbody>
            {Object.entries(grouped).map(([etapa, group]) => (
              <React.Fragment key={"g-"+etapa}>
                <tr className="bg-secondary/60">
                  {etapa === "Sem etapa" ? (
                    <td colSpan={9} className="font-semibold">
                      <span className="text-muted-foreground italic">{group.label}</span>
                    </td>
                  ) : (
                    <EtapaEditor
                      key={etapa}
                      etapa={etapa}
                      draftEtapa={group.label}
                      onDraftChange={(draft: string)=>setEtapaDrafts(prev => ({ ...prev, [etapa]: draft }))}
                      onRename={(nn)=>{
                        setEtapaDrafts(prev => { const next = { ...prev }; delete next[etapa]; return next; });
                        renameEtapa(etapa, nn);
                      }}
                      onDelete={(currentLabel: string)=>askDeleteEtapa(etapa, currentLabel)}
                    />
                  )}
                  <td className="num font-semibold">{fmtBRL(totalEtapa(etapa, group.list))}</td>
                  <td></td>
                </tr>
                {group.list.map((i) => {
                  const pu = Number(i.preco_unitario);
                  const itemPct = itemBdiPct(i);
                  const puBdi = pu * (1 + itemPct);
                  const tot = Number(i.quantidade) * puBdi;
                  return (
                    <tr key={i.id} className={i.fonte && i.codigo ? "cursor-pointer hover:bg-muted/40" : ""}>
                      <td onClick={(e)=>e.stopPropagation()}><input className="w-full bg-transparent outline-none" defaultValue={i.item ?? ""} onBlur={(e)=>updateField(i.id,"item",e.target.value)} /></td>
                      <td>
                        {i.fonte && i.codigo ? (
                          <button type="button" className="inline-flex items-center gap-1 text-primary hover:underline" onClick={()=>setExplodeRow(i)} title="Composição de Preço Unitário">
                            <Layers className="size-3" />{i.fonte}
                          </button>
                        ) : (i.fonte || "—")}
                      </td>
                      <td className="text-muted-foreground">{i.codigo || "—"}</td>
                      <td className="text-muted-foreground">{i.descricao}</td>
                      <td className="text-muted-foreground">{i.unidade ?? "—"}</td>
                      <td className="num" onClick={(e)=>e.stopPropagation()}><input className="w-full text-right bg-transparent outline-none" type="number" step="0.01" defaultValue={i.quantidade} onBlur={(e)=>updateField(i.id,"quantidade",Number(e.target.value))} /></td>
                      <td className="num text-muted-foreground">{fmtBRL(pu)}</td>
                      <td className="num text-muted-foreground" onClick={e => e.stopPropagation()}>
                        {bdis.length > 1 ? <Select value={i.bdi_id ?? "__default__"} onValueChange={value => void changeItemBdi(i, value)}><SelectTrigger className="h-8 min-w-28 text-xs"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="__default__">Padrão · {fmtPct(bdiPct)}</SelectItem>{bdis.map(b => <SelectItem key={b.id} value={b.id}>{b.nome} · {fmtPct(Number(b.bdi_pct))}</SelectItem>)}</SelectContent></Select> : fmtPct(itemPct)}
                      </td>
                      <td className="num">{fmtBRL(puBdi)}</td>
                      <td className="num font-medium">{fmtBRL(tot)}</td>
                      <td className="whitespace-nowrap">
                        <button type="button" onClick={()=>setEditingItem(i)} className="mr-1 text-primary hover:opacity-70" title="Editar ou substituir item"><Pencil className="size-4"/></button>
                        <button type="button" onClick={()=>setConfirmItem(i)} className="text-destructive hover:opacity-70" title="Excluir item"><Trash2 className="size-4"/></button>
                      </td>
                    </tr>
                  );
                })}
                {group.list.length===0 && !hasSubetapas(grouped, etapa) && <tr><td colSpan={11} className="text-center text-muted-foreground py-3 text-xs italic">Etapa vazia — adicione itens a ela.</td></tr>}
              </React.Fragment>
            ))}
            {items.length===0 && etapasExistentes.length===0 && <tr><td colSpan={11} className="text-center text-muted-foreground py-8">Crie uma etapa e adicione o primeiro item.</td></tr>}
            <tr><td colSpan={9} className="text-right font-semibold">TOTAL c/ BDI</td><td className="num font-bold">{fmtBRL(total)}</td><td></td></tr>
          </tbody>
        </table>
      </div>
      <ExplosaoSheet row={explodeRow} onClose={()=>setExplodeRow(null)} regime={regime} uf={explodeRow?.uf_precos ?? uf} mesRef={refPrecos ? parseRef(refPrecos).mes : null} />
      <ConfirmDialog
        open={!!confirmItem}
        title="Excluir item"
        message={confirmItem ? `Excluir o item "${confirmItem.item ?? ""} — ${confirmItem.descricao}"?` : ""}
        onCancel={()=>setConfirmItem(null)}
        onConfirm={async ()=>{ if (confirmItem) { await remove(confirmItem.id); setConfirmItem(null); } }}
      />
      <ConfirmDialog
        open={!!confirmEtapa}
        title="Excluir etapa"
        message={confirmEtapa ? `Excluir a etapa "${confirmEtapa.label}"${confirmEtapa.affected.length ? ` e seus ${confirmEtapa.affected.length} item(ns) da hierarquia atual` : ""}?` : ""}
        onCancel={()=>setConfirmEtapa(null)}
        onConfirm={doDeleteEtapa}
      />
    </div>
  );
}

function ExplosaoSheet({ row, onClose, regime, uf, mesRef }: { row: Item | null; onClose: () => void; regime: string; uf: string | null; mesRef: string | null }) {
  const [rows, setRows] = useState<any[]>([]);
  const [precos, setPrecos] = useState<Record<string, number>>({});
  const [composicaoTotal, setComposicaoTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!row) return;
    setComposicaoTotal(null);
    setLoading(true);
    (async () => {
      const { data, error } = await (supabase as any)
        .from("catalogo_composicao_itens")
        .select("*")
        .in("fonte", Array.from(new Set([row.fonte!, "PRÓPRIA", "PROPRIA"])))
        .eq("codigo_composicao", row.codigo!);
      if (error) {
        console.error("Erro ao carregar itens da composição", error);
        setRows([]);
        setLoading(false);
        return;
      }
      const items = data ?? [];
      const itemsWithMeta = await Promise.all(items.map(async (r: any) => {
        let fonteItem = String(r.fonte_item || "");
        if (!fonteItem && row.fonte === "PRÓPRIA") {
          const sourceTable = r.tipo_item === "COMPOSICAO" ? "catalogo_composicoes" : "catalogo_insumos";
          const codeVariants = [String(r.codigo_item), String(r.codigo_item).padStart(8, "0")];
          const { data: sources } = await (supabase as any).from(sourceTable).select("fonte").in("codigo", codeVariants).neq("fonte", "PRÓPRIA").limit(1);
          fonteItem = sources?.[0]?.fonte ?? "";
        }
        fonteItem = fonteItem || String(row.fonte!);
        const isQuote = Boolean(r.cotacao_id)
          || String(r.fonte_item || "").toUpperCase() === "COTAÇÃO"
          || String(r.tipo_item || "").toUpperCase() === "COTACAO"
          || /^COT[-_]/i.test(String(r.codigo_item || ""));
        let quote: any = null;
        if (isQuote) {
          let quoteQuery: any = (supabase as any).from("cotacoes_empresa")
            .select("id,codigo,descricao,unidade,tipo_item");
          quoteQuery = r.cotacao_id
            ? quoteQuery.eq("id", r.cotacao_id)
            : quoteQuery.eq("codigo", String(r.codigo_item));
          quote = (await quoteQuery.maybeSingle()).data;
        }
        const table = r.tipo_item === "COMPOSICAO" ? "catalogo_composicoes" : "catalogo_insumos";
        const codeVariants = [String(r.codigo_item), String(r.codigo_item).padStart(8, "0")];
        const { data: metadataRows } = await (supabase as any).from(table).select("codigo,descricao,unidade").eq("fonte", fonteItem).in("codigo", codeVariants).limit(1);
        const metadata = quote ?? metadataRows?.[0];
        return { ...r, cotacao_id: quote?.id ?? r.cotacao_id ?? null, fonte_item: quote ? "COTAÇÃO" : fonteItem, tipo_item: quote ? (String(quote.tipo_item).toLowerCase().includes("compos") ? "COMPOSICAO" : "INSUMO") : r.tipo_item, descricao: metadata?.descricao ?? quote?.descricao ?? r.codigo_item ?? "", unidade: metadata?.unidade ?? quote?.unidade ?? "" };
      }));
      setRows(itemsWithMeta);
      const entries = await Promise.all(itemsWithMeta.map(async (r: any) => {
        const fonteItem = String(r.fonte_item || row.fonte!);
        if (r.cotacao_id || fonteItem.toUpperCase() === "COTAÇÃO") {
          const { data: quotePrice } = await supabase.rpc("calcular_cotacao", { p_cotacao_id: r.cotacao_id });
          return [String(r.cotacao_id || r.codigo_item), Number(quotePrice) || 0] as const;
        }
        if (r.tipo_item !== "COMPOSICAO") {
          const col = regime === "desonerado" ? "preco_desonerado" : "preco_nao_desonerado";
          let query: any = (supabase as any).from("precos_historicos_insumos").select(`uf,${col}`).eq("fonte", fonteItem).in("codigo_insumo", [String(r.codigo_item), String(r.codigo_item).padStart(8, "0")]);
          if (uf) query = query.in("uf", [uf, "BR"]);
          if (mesRef) query = query.eq("mes_ref", mesRef);
          else query = query.order("mes_ref", { ascending: false });
          const { data: prices } = await query.limit(1);
          return [String(r.cotacao_id || r.codigo_item), Number(prices?.[0]?.[col] ?? 0)] as const;
        }
        const { data } = await supabase.rpc("calcular_custo_composicao", {
          p_fonte: fonteItem, p_codigo: String(r.codigo_item), p_uf: uf?.trim() || "PB", p_mes_ref: mesRef ?? "", p_regime: regime,
        });
        return [String(r.cotacao_id || r.codigo_item), Number(data) || 0] as const;
      }));
      setPrecos(Object.fromEntries(entries));
      const { data: officialPrice } = await supabase.rpc("calcular_custo_composicao", {
        p_fonte: row.fonte!,
        p_codigo: String(row.codigo),
        p_uf: uf?.trim() || "PB",
        p_mes_ref: mesRef ?? "",
        p_regime: regime,
      });
      if (Number.isFinite(Number(officialPrice)) && Number(officialPrice) > 0) {
        setComposicaoTotal(Number(officialPrice));
      }
      setLoading(false);
    })();
  }, [row, regime, uf, mesRef]);
  const priceOf = (r: any) => Number(precos[r.cotacao_id || r.codigo_item || ""] ?? 0);
  const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
  const subtotalOf = (r: any) => round2(Number(r.coeficiente) * priceOf(r));
  const total = composicaoTotal ?? rows.reduce((s, r) => s + subtotalOf(r), 0);
  return (
    <Sheet open={!!row} onOpenChange={(o)=>{ if (!o) onClose(); }}>
      <SheetContent side="right" className="sm:max-w-2xl w-full overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Composição de Preço Unitário</SheetTitle>
          <SheetDescription>
            {row ? <>{row.fonte} · {row.codigo} — {row.descricao}</> : null}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 overflow-x-auto rounded border">
          <table className="budget-table">
            <thead><tr>
              <th>Fonte</th><th>Tipo</th><th>Código</th><th>Descrição</th><th>Un.</th>
              <th className="num">Coef.</th><th className="num">Preço Unit.</th><th className="num">Subtotal</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.fonte_item ?? "—"}</td><td>{r.tipo_item ?? "—"}</td>
                  <td>{r.codigo_item ?? "—"}</td>
                  <td>{r.descricao}</td>
                  <td>{r.unidade ?? "—"}</td>
                  <td className="num">{Number(r.coeficiente).toLocaleString("pt-BR",{minimumFractionDigits:4,maximumFractionDigits:6})}</td>
                  <td className="num">{fmtBRL(priceOf(r))}</td>
                  <td className="num">{fmtBRL(subtotalOf(r))}</td>
                </tr>
              ))}
              {!loading && rows.length === 0 && (
                <tr><td colSpan={8} className="text-center text-muted-foreground py-6 text-xs italic">
                  Nenhuma composição cadastrada para este código.
                </td></tr>
              )}
            </tbody>
            {rows.length > 0 && (
              <tfoot>
                <tr className="font-semibold bg-secondary/40">
                  <td colSpan={7} className="text-right">Custo total da composição</td>
                  <td className="num">{fmtBRL(total)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function AddItemDialog({ orcId, open, setOpen, onAdded, nextOrdem, regime, uf, refPrecos, editingItem = null }: any) {
  const [tab, setTab] = useState("base");
  const [tipoBase, setTipoBase] = useState<"COMPOSICAO" | "INSUMO">("COMPOSICAO");
  const ref = parseRef(refPrecos);
  const mesUse: string | null = ref.mes;
  const defaultFonte = ref.fonte ?? "__all";
  const [fonte, setFonte] = useState<string>(ref.fonte ?? "__all");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<any[]>([]);
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [item, setItem] = useState("");
  const [quant, setQuant] = useState("1");
  const [itemUf, setItemUf] = useState<string>(uf || "");

  // manual fields
  const [m, setM] = useState({ descricao: "", unidade: "un", preco_unitario: "0" });

  const ufUse = (uf && String(uf).trim()) || "PB";

  useEffect(() => {
    if (!open) return;
    if (editingItem) {
      setItem(editingItem.item ?? "");
      setQuant(String(editingItem.quantidade ?? 1));
      setFonte(editingItem.fonte === "COTAÇÃO" ? "COTAÇÃO" : FONTES_ALL.includes(editingItem.fonte) ? editingItem.fonte : "__all");
      setItemUf(editingItem.uf_precos || uf || "");
      setTab(editingItem.codigo ? "base" : "manual");
      setTipoBase("COMPOSICAO");
      if (editingItem.codigo && editingItem.fonte) {
        void Promise.all([
          (supabase as any).from("catalogo_composicoes").select("codigo").eq("fonte", editingItem.fonte).eq("codigo", editingItem.codigo).limit(1),
          (supabase as any).from("catalogo_insumos").select("codigo").eq("fonte", editingItem.fonte).eq("codigo", editingItem.codigo).limit(1),
        ]).then(([composicoes, insumos]) => {
          if (insumos.data?.length && !composicoes.data?.length) setTipoBase("INSUMO");
          else setTipoBase("COMPOSICAO");
        });
      }
      setQ(editingItem.codigo ?? editingItem.descricao ?? "");
      setM({ descricao: editingItem.descricao ?? "", unidade: editingItem.unidade ?? "un", preco_unitario: String(editingItem.preco_unitario ?? 0) });
    } else {
      setItem(""); setQuant("1"); setItemUf(uf || ""); setQ("");
      setM({ descricao: "", unidade: "un", preco_unitario: "0" });
      setFonte(defaultFonte);
    }
  }, [open, editingItem, defaultFonte]);

  const resolvePrice = useCallback(async (r: any) => {
    if (r.tipo_item === "COTACAO") {
      const [{ data: quote, error: quoteError }, { data: proposals, error: proposalsError }] = await Promise.all([
        (supabase as any).from("cotacoes_empresa").select("metodo_calculo").eq("id", r.cotacao_id).single(),
        (supabase as any).from("cotacao_propostas").select("valor").eq("cotacao_id", r.cotacao_id),
      ]);
      if (quoteError) throw quoteError;
      if (proposalsError) throw proposalsError;
      const values = (proposals ?? []).map((p: any) => Number(p.valor)).filter(Number.isFinite);
      if (!values.length) return 0;
      if (quote?.metodo_calculo === "menor") return Math.min(...values);
      if (quote?.metodo_calculo === "media") return values.reduce((sum: number, value: number) => sum + value, 0) / values.length;
      const sorted = [...values].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    }
    if (r.tipo_item === "COMPOSICAO") {
      const { data, error } = await supabase.rpc("calcular_custo_composicao" as any, {
        p_fonte: r.fonte, p_codigo: String(r.codigo),
        p_uf: itemUf || ufUse, p_mes_ref: (mesUse ?? null) as any, p_regime: regime,
      });
      if (error) throw error;
      return Number(data ?? 0);
    }

    const coluna = regime === "desonerado" ? "preco_desonerado" : "preco_nao_desonerado";
    let query: any = (supabase as any).from("precos_historicos_insumos")
      .select(`uf,mes_ref,${coluna}`)
      .eq("codigo_insumo", String(r.codigo))
      .eq("fonte", r.fonte);
    if (mesUse) query = query.eq("mes_ref", mesUse);
    const { data, error } = await query.order("mes_ref", { ascending: false }).limit(100);
    if (error) throw error;
    const rows = data ?? [];
    const match = rows.find((p: any) => String(p.uf).toUpperCase() === String(itemUf || ufUse).toUpperCase())
      ?? rows.find((p: any) => String(p.uf).toUpperCase() === "BR")
      ?? rows[0];
    return Number(match?.[coluna] ?? 0);
  }, [ufUse, itemUf, mesUse, regime]);

  useEffect(() => {
    const t = setTimeout(async () => {
      if (fonte === "COTAÇÃO") {
        let quoteQuery: any = (supabase as any).from("cotacoes_empresa").select("id,descricao,unidade,codigo").order("updated_at", { ascending: false }).limit(30);
        if (q.trim()) quoteQuery = quoteQuery.ilike("descricao", `%${q.trim()}%`);
        const { data } = await quoteQuery;
        const quoteRows = (data ?? []).map((r: any) => ({ cotacao_id: r.id, codigo: r.codigo || r.id.slice(0, 8), fonte: "COTAÇÃO", descricao: r.descricao, unidade: r.unidade, tipo_item: "COTACAO" }));
        setResults(quoteRows); setPrices({});
        const entries = await Promise.all(quoteRows.map(async (r: any) => { try { return [`${r.fonte}|${r.cotacao_id}`, await resolvePrice(r)] as const; } catch { return [`${r.fonte}|${r.cotacao_id}`, 0] as const; } }));
        setPrices(Object.fromEntries(entries));
        return;
      }
      const makeQuery = (byCode: boolean) => {
        const tabela = tipoBase === "COMPOSICAO" ? "catalogo_composicoes" : "catalogo_insumos";
        let x: any = (supabase as any).from(tabela)
          .select("codigo,fonte,descricao,unidade")
          .limit(30);
        if (fonte !== "__all") x = x.eq("fonte", fonte);
        if (q.trim() && byCode) x = x.ilike("codigo", `%${q.trim()}%`);
        if (q.trim() && !byCode) {
          const keywords = searchKeywords(q);
          if (!keywords.length) return null;
          keywords.forEach(keyword => { x = x.ilike("descricao", `%${keyword}%`); });
        }
        return x;
      };
      const queryBuilders = q.trim() ? [makeQuery(true), makeQuery(false)].filter(Boolean) : [makeQuery(false)];
      const queries = await Promise.all(queryBuilders.map((query: any) => query));
      const data = Array.from(new Map(queries.flatMap((x: any) => x?.data ?? []).map((r: any) => [`${r.fonte}|${r.codigo}`, r])).values());
      const rows = (data ?? []).map((r:any) => ({
         codigo: r.codigo,
         fonte: r.fonte,
         descricao: r.descricao,
         unidade: r.unidade,
         tipo_item: tipoBase,
      }));
      setResults(rows);
      setPrices({});
      const entries = await Promise.all(rows.map(async (r: any) => {
        try {
          return [`${r.fonte}|${r.codigo}`, await resolvePrice(r)] as const;
        } catch { return [`${r.fonte}|${r.codigo}`, 0] as const; }
      }));
      setPrices(Object.fromEntries(entries));
    }, 250);
    return () => clearTimeout(t);
  }, [q, fonte, tipoBase, regime, ufUse, mesUse, resolvePrice]);

  const addFromBase = async (r: any) => {
    let preco = 0;
    try {
      preco = await resolvePrice(r);
    } catch (error: any) {
      console.error("Erro ao calcular preço do item", error);
      return toast.error(`Não foi possível calcular o preço: ${error?.message || "verifique as propostas e as permissões da cotação"}`);
    }
    const payload = {
      item: item || null,
      fonte: r.fonte, codigo: String(r.codigo), descricao: r.descricao, unidade: r.unidade,
      quantidade: Number(quant.replace(",", ".") || 1),
      preco_unitario: preco,
      uf_precos: itemUf || null,
      cotacao_id: r.cotacao_id || null,
    };
    let result = editingItem
      ? await (supabase.from("orcamento_itens") as any).update(payload).eq("id", editingItem.id)
      : await (supabase.from("orcamento_itens") as any).insert({ orcamento_id: orcId, ordem: nextOrdem, etapa: null, ...payload });
    if (result.error && /uf_precos|schema cache/i.test(result.error.message)) {
      const { uf_precos: _ufPrecos, ...payloadCompat } = payload;
      result = editingItem
        ? await (supabase.from("orcamento_itens") as any).update(payloadCompat).eq("id", editingItem.id)
        : await (supabase.from("orcamento_itens") as any).insert({ orcamento_id: orcId, ordem: nextOrdem, etapa: null, ...payloadCompat });
      if (!result.error) toast.warning("Item salvo sem a UF específica porque a coluna uf_precos ainda não foi criada no banco.");
    }
    if (result.error) return toast.error(`Não foi possível ${editingItem ? "substituir" : "adicionar"} o item: ${result.error.message}`);
    if (!preco) {
      toast.warning(r.tipo_item === "COTACAO"
        ? "Item salvo sem preço porque a cotação ainda não possui propostas com valor."
        : "Item salvo sem preço (insumo sem preço para a UF/mês).");
    }
    else toast.success(editingItem ? "Item substituído" : "Item adicionado");
    setOpen(false); onAdded();
  };
  const addManual = async () => {
    if (!m.descricao) return toast.error("Descrição obrigatória");
    const payload = { item: item || null, fonte: "COMP", codigo: null, descricao: m.descricao, unidade: m.unidade, quantidade: Number(quant.replace(",", ".") || 1), preco_unitario: Number(m.preco_unitario.replace(",", ".") || 0) };
    const result = editingItem
      ? await (supabase.from("orcamento_itens") as any).update(payload).eq("id", editingItem.id)
      : await (supabase.from("orcamento_itens") as any).insert({ orcamento_id: orcId, ordem: nextOrdem, etapa: null, ...payload });
    if (result.error) return toast.error(`Não foi possível salvar o item: ${result.error.message}`);
    toast.success(editingItem ? "Item atualizado" : "Item adicionado"); setOpen(false); onAdded();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!editingItem && <DialogTrigger asChild><Button><Plus className="mr-2 size-4"/>Adicionar item</Button></DialogTrigger>}
      <DialogContent className="max-w-5xl">
        <DialogHeader><DialogTitle>{editingItem ? "Editar ou substituir item" : "Adicionar item"}</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">O item é agrupado automaticamente na etapa cujo prefixo corresponde (ex.: item “1.1” entra na etapa “1 - …”). Preços filtrados por: <strong>{regime === "desonerado" ? "Desonerado" : "Não Desonerado"}</strong> · UF <strong>{ufUse}</strong> · Base <strong>{refPrecos ? fmtRef(refPrecos) : "mais recente"}</strong>.</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Item nº (prefixo hierárquico)"><Input value={item} onChange={(e)=>setItem(e.target.value)} placeholder="Ex.: 1.1" /></Field>
          <Field label="Quantidade"><Input value={quant} onChange={(e)=>setQuant(e.target.value)} /></Field>
        </div>
        <div className="rounded-lg border bg-muted/20 p-3">
          <Field label="UF da referência deste item">
            <Select value={itemUf || ufUse} onValueChange={setItemUf}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">{UFS.map(value => <SelectItem key={value} value={value}>{value}{value === ufUse ? " — padrão do orçamento" : ""}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <p className="mt-1 text-xs text-muted-foreground">Permite combinar referências no mesmo orçamento, como SINAPI/PB e ORSE/SE.</p>
        </div>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList><TabsTrigger value="base">Das bases de preços</TabsTrigger><TabsTrigger value="manual">Item manual</TabsTrigger></TabsList>
          <TabsContent value="base">
            <div className="flex gap-2 mt-2" role="group" aria-label="Tipo de item da base">
              <Button type="button" size="sm" variant={fonte !== "COTAÇÃO" && tipoBase === "COMPOSICAO" ? "default" : "outline"} onClick={() => { setTipoBase("COMPOSICAO"); if (fonte === "COTAÇÃO") setFonte("__all"); }}>
                Composições
              </Button>
              <Button type="button" size="sm" variant={fonte !== "COTAÇÃO" && tipoBase === "INSUMO" ? "default" : "outline"} onClick={() => { setTipoBase("INSUMO"); if (fonte === "COTAÇÃO") setFonte("__all"); }}>
                Insumos
              </Button>
              <Button type="button" size="sm" variant={fonte === "COTAÇÃO" ? "default" : "outline"} onClick={() => setFonte("COTAÇÃO")}>
                Cotação
              </Button>
            </div>
            <div className="flex gap-2 mt-2">
              <Select value={fonte} onValueChange={(v)=>setFonte(v)}>
                <SelectTrigger className="w-40"><SelectValue/></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all">Todas as fontes</SelectItem>
                  {FONTES_ALL.map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
                </SelectContent>
              </Select>
              <div className="relative flex-1"><Search className="absolute left-2 top-2.5 size-4 text-muted-foreground"/><Input className="pl-8" placeholder={fonte === "COTAÇÃO" ? "Buscar cotação por descrição…" : `Buscar ${tipoBase === "COMPOSICAO" ? "composição" : "insumo"} por código ou descrição…`} value={q} onChange={(e)=>setQ(e.target.value)} /></div>
            </div>
            <div className="mt-3 max-h-80 overflow-auto rounded border">
              <table className="budget-table min-w-[760px]">
                <thead><tr><th>Tipo</th><th>Fonte</th><th>Cód.</th><th>Descrição</th><th>Un.</th><th className="num">Preço</th><th></th></tr></thead>
                <tbody>{results.map((r,i)=>{ const pk = r.tipo_item === "COTACAO" ? `${r.fonte}|${r.cotacao_id}` : `${r.fonte}|${r.codigo}`; const pv = prices[pk]; return (<tr key={r.tipo_item === "COTACAO" ? r.cotacao_id : `${r.fonte}|${r.codigo}|${i}`}><td>{r.tipo_item === "COMPOSICAO" ? "Composição" : r.tipo_item === "COTACAO" ? "Cotação" : "Insumo"}</td><td>{r.fonte}</td><td>{r.codigo}</td><td>{r.descricao}</td><td>{r.unidade}</td><td className="num">{pv===undefined ? "…" : fmtBRL(pv)}</td><td><Button size="sm" variant="secondary" onClick={()=>addFromBase(r)}>{editingItem ? "Substituir" : "Adicionar"}</Button></td></tr>);})}</tbody>
              </table>
            </div>
          </TabsContent>
          <TabsContent value="manual">
            <div className="grid grid-cols-3 gap-3 mt-3">
              <div className="col-span-2"><Label>Descrição</Label><Textarea rows={2} value={m.descricao} onChange={(e)=>setM({...m,descricao:e.target.value})}/></div>
              <div><Label>Unidade</Label><Input value={m.unidade} onChange={(e)=>setM({...m,unidade:e.target.value})}/></div>
              <div><Label>Preço Unitário (R$)</Label><Input value={m.preco_unitario} onChange={(e)=>setM({...m,preco_unitario:e.target.value})}/></div>
            </div>
            <DialogFooter className="mt-4"><Button onClick={addManual}>{editingItem ? "Salvar item manual" : "Adicionar item manual"}</Button></DialogFooter>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/* ---------- RESUMO ---------- */
/** Linhas do resumo: cada etapa soma todos os itens descendentes pelo prefixo hierárquico. */
function useResumoRows(orcId: string, items: Item[]) {
  const [etapasExtra] = useEtapasExtra(orcId);
  return useMemo(() => {
    const set = new Set<string>();
    items.forEach(i => { if (i.etapa) set.add(i.etapa); });
    etapasExtra.forEach(e => set.add(e));
    const groups = groupItemsByEtapa(items, Array.from(set));
    const rows = Object.entries(groups).map(([etapa, g]) => {
      const pfx = prefixOf(etapa);
      const total = totalEtapaComDescendentes(groups, etapa);
      return { label: g.label, total, nivel: pfx ? pfx.split(".").length - 1 : 0 };
    });
    // base do % = somente etapas de nível raiz (evita contar subetapas duas vezes)
    const base = rows.filter(r => r.nivel === 0).reduce((a, r) => a + r.total, 0) || 1;
    return { rows, base };
  }, [items, etapasExtra]);
}

function ResumoTab({ orcId, items, subtotal, totalEncargos, totalComBdi, orc }: any) {
  const { rows, base: totGrupos } = useResumoRows(orcId, items);
  return (
    <div className="mt-4 grid lg:grid-cols-3 gap-6">
      <div className="lg:col-span-2 rounded-lg border bg-card overflow-hidden">
        <table className="budget-table">
          <thead><tr><th>Etapa</th><th className="num">Total</th><th className="num">% Obra</th></tr></thead>
          <tbody>
            {rows.map((r,idx)=>(<tr key={idx} className={r.nivel===0?"font-medium":""}><td style={{paddingLeft: 8 + r.nivel*16}}>{r.label}</td><td className="num">{fmtBRL(r.total)}</td><td className="num">{fmtPct(r.total/totGrupos)}</td></tr>))}
            <tr className="font-semibold"><td>SUBTOTAL</td><td className="num">{fmtBRL(subtotal)}</td><td className="num">100,00%</td></tr>
            <tr><td>BDI ({fmtPct(orc.bdi_pct)})</td><td className="num">{fmtBRL(totalComBdi - subtotal)}</td><td></td></tr>
            <tr className="bg-primary/10 font-bold"><td>TOTAL GERAL</td><td className="num">{fmtBRL(totalComBdi)}</td><td></td></tr>
          </tbody>
        </table>
      </div>
      <div className="space-y-3">
        <Card label="Subtotal de itens" value={fmtBRL(subtotal)} />
        <Card label="Encargos referenciais" value={fmtBRL(totalEncargos)} hint={fmtPct(orc.encargos_pct) + " sobre subtotal"} />
        <Card label="BDI aplicado" value={fmtPct(orc.bdi_pct)} />
        <Card label="TOTAL c/ BDI" value={fmtBRL(totalComBdi)} highlight />
      </div>
    </div>
  );
}

/* ---------- CRONOGRAMA F/F ---------- */
function normalizeCronogramaEtapa(etapa: string) {
  const value = String(etapa || "").trim();
  return value === "1 - Serviço Preliminares" ? "1 - Serviços Preliminares" : value;
}

function CronogramaTab({ orcId, items, totalComBdi, orc, onSaved }: { orcId: string; items: Item[]; totalComBdi: number; orc: any; onSaved: () => void }) {
  const [etapasExtra] = useEtapasExtra(orcId);
  const [persistedEtapas, setPersistedEtapas] = useState<string[]>([]);
  const etapasExistentes = useMemo(() => {
    const set = new Set<string>();
    items.forEach(i => { if (i.etapa) set.add(normalizeCronogramaEtapa(i.etapa)); });
    etapasExtra.forEach(e => set.add(normalizeCronogramaEtapa(e)));
    persistedEtapas.forEach(e => set.add(normalizeCronogramaEtapa(e)));
    return Array.from(set);
  }, [items, etapasExtra, persistedEtapas]);
  const groups = useMemo(() => groupItemsByEtapa(items, etapasExistentes), [items, etapasExistentes]);
  const etapas = useMemo(
    () => Object.values(groups).map(g => g.label).filter(l => l !== "Sem etapa" || (groups["Sem etapa"]?.list.length ?? 0) > 0),
    [groups]
  );
  const totaisPorEtapa = useMemo(() => {
    const m: Record<string, number> = {};
    Object.values(groups).forEach(g => {
      m[g.label] = g.list.reduce((s, i) => s + Number(i.quantidade) * Number(i.preco_unitario), 0);
    });
    return m;
  }, [groups]);
  const subtotalAll = Object.values(totaisPorEtapa).reduce((a, b) => a + b, 0);
  const [meses, setMeses] = useState(6);
  const [grid, setGrid] = useState<Record<string, Record<number, number>>>({});
  const mesesStorageKey = `orcamento_${orcId}_cronograma_meses`;

  useEffect(() => {
    const savedMonths = Number(orc.cronograma_meses);
    const legacyMonths = Number(window.localStorage.getItem(mesesStorageKey));
    const value = Number.isFinite(savedMonths) && savedMonths >= 1
      ? Math.trunc(savedMonths)
      : Number.isFinite(legacyMonths) && legacyMonths >= 1 ? Math.trunc(legacyMonths) : 6;
    const normalized = Math.min(36, Math.max(1, value));
    setMeses(normalized);
    if (!(Number.isFinite(savedMonths) && savedMonths >= 1) && normalized !== 6) {
      void supabase.from("orcamentos").update({ cronograma_meses: normalized }).eq("id", orcId);
    }
  }, [mesesStorageKey, orc.cronograma_meses, orcId]);

  useEffect(() => {
    (async () => {
      const { data } = await supabase.from("orcamento_cronograma").select("*").eq("orcamento_id", orcId);
      const g: Record<string, Record<number, number>> = {};
      (data ?? []).forEach((r: any) => {
        const etapa = normalizeCronogramaEtapa(r.etapa);
        let percentual = Number(r.percentual);
        // Compatibilidade com registros antigos que armazenavam 20 em vez de 0,20.
        if (percentual > 1 && percentual <= 100) percentual /= 100;
        (g[etapa] ??= {})[r.mes] = percentual;
      });
      setGrid(g);
      // Etapas criadas por outro usuário também passam a aparecer neste navegador.
      // Elas não dependem mais apenas do localStorage de cada usuário.
      setPersistedEtapas(Object.keys(g));
      const maxSavedMonth = (data ?? []).reduce((max: number, r: any) => Math.max(max, Number(r.mes) || 0), 0);
      if (maxSavedMonth > 0) {
        setMeses(current => Math.min(36, Math.max(current, maxSavedMonth)));
      }
    })();
  }, [orcId]);

  const updateCell = (etapa: string, mes: number, val: number) => {
    setGrid(prev => ({ ...prev, [etapa]: { ...(prev[etapa]||{}), [mes]: val } }));
  };

  const saveCell = async (etapa: string, mes: number, percent: number) => {
    const val = Math.max(0, Math.min(100, percent)) / 100;
    const etapaNormalizada = normalizeCronogramaEtapa(etapa);
    updateCell(etapaNormalizada, mes, val);
    const { error } = await supabase.from("orcamento_cronograma").upsert({ orcamento_id: orcId, etapa: etapaNormalizada, mes, percentual: val }, { onConflict: "orcamento_id,etapa,mes" });
    if (error) toast.error(`Não foi possível salvar o cronograma: ${error.message}`);
  };

  const saveMeses = async (value: number) => {
    setMeses(value);
    window.localStorage.setItem(mesesStorageKey, String(value));
    const { error } = await supabase.from("orcamentos").update({ cronograma_meses: value }).eq("id", orcId);
    if (error) toast.error(`Não foi possível salvar a quantidade de meses: ${error.message}`);
    else onSaved();
  };

  const fator = totalComBdi / Math.max(subtotalAll, 1);
  // Subetapas descendentes (por prefixo hierárquico) de cada etapa
  const descendentes = useMemo(() => {
    const m: Record<string, string[]> = {};
    etapas.forEach(e => {
      const p = prefixOf(e);
      m[e] = p ? etapas.filter(o => o !== e && prefixOf(o).startsWith(p + ".")) : [];
    });
    return m;
  }, [etapas]);
  const isParent = (e: string) => (descendentes[e]?.length ?? 0) > 0;
  const etapasDaSubarvore = (e: string) => [e, ...(descendentes[e] ?? [])];
  const totalEtapa = (e: string) => {
    return totalEtapaComDescendentes(groups, e) * fator;
  };
  const pctCell = (e: string, mes: number): number => {
    if (!isParent(e)) return grid[e]?.[mes] || 0;
    const tot = totalEtapa(e);
    if (tot <= 0) return 0;
    return etapasDaSubarvore(e).reduce((sum, stage) => sum + (grid[stage]?.[mes] || 0) * (totaisPorEtapa[stage] || 0) * fator, 0) / tot;
  };
  const valorMes = (mes: number) => etapas.reduce((sum, e) => sum + (grid[e]?.[mes] || 0) * (totaisPorEtapa[e] || 0) * fator, 0);
  const valoresMensais = Array.from({ length: meses }, (_, i) => valorMes(i + 1));
  const totalPeriodo = valoresMensais.reduce((sum, value) => sum + value, 0);
  const valoresAcumulados = valoresMensais.reduce<number[]>((acc, value, index) => {
    acc.push((acc[index - 1] ?? 0) + value);
    return acc;
  }, []);


  return (
    <div className="mt-4">
      <div className="flex items-center gap-3 mb-3">
        <Label>Meses:</Label>
        <Input className="w-24" type="number" min={1} max={36} value={meses} onChange={(e)=>{
          const value = Math.max(1, Math.min(36, Number(e.target.value) || 1));
          void saveMeses(value);
        }} />
        <p className="text-xs text-muted-foreground">Informe o percentual de execução de cada etapa por mês (0 a 100%).</p>
      </div>
      <div className="overflow-x-auto rounded border bg-card">
        <table className="budget-table">
          <thead><tr><th>Etapa</th>{Array.from({length:meses},(_,i)=>i+1).map(m=>(<th key={m} className="num">M{m}</th>))}<th className="num">Σ</th></tr></thead>
          <tbody>
            {etapas.map(e=>{
              const sum = Array.from({length:meses},(_,i)=>i+1).reduce((s,m)=>s+pctCell(e, m),0);
              const parent = isParent(e);
              return (
                <tr key={e} className={parent ? "bg-secondary/30 font-semibold" : undefined}>
                  <td className="font-medium">{e}</td>
                  {Array.from({length:meses},(_,i)=>i+1).map(m=> parent ? (
                    <td key={m} className="num" title="Calculado a partir das subetapas">{fmtPct(pctCell(e, m))}</td>
                  ) : (
                    <td key={m} className="num">
                      <div className="flex min-w-20 items-center justify-end gap-1">
                        <input
                          className="w-14 bg-transparent text-right outline-none"
                          type="number"
                          min={0}
                          max={100}
                          step="0.01"
                          value={grid[e]?.[m] == null ? "" : Number((grid[e][m] * 100).toFixed(2))}
                          onChange={(event) => {
                            const percent = Math.max(0, Math.min(100, Number(event.target.value) || 0));
                            updateCell(e, m, percent / 100);
                          }}
                          onBlur={(event)=>saveCell(e, m, Number(event.target.value) || 0)}
                          aria-label={`${e}, mês ${m}, percentual`}
                        />
                        <span className="text-muted-foreground">%</span>
                      </div>
                    </td>
                  ))}
                  <td className={"num font-medium " + (Math.abs(sum-1)<0.001?"text-success":"text-warning")}>{fmtPct(sum)}</td>
                </tr>
              );
            })}
            <tr className="bg-secondary/50 font-semibold">
              <td>TOTAL PERÍODO</td>
              {valoresMensais.map((value, index) => <td key={index + 1} className="num">{fmtBRL(value)}</td>)}
              <td className="num">{fmtBRL(totalPeriodo)}</td>
            </tr>
            <tr className="bg-secondary/50 font-semibold">
              <td>TOTAL ACUMULADO</td>
              {valoresAcumulados.map((value, index) => <td key={index + 1} className="num">{fmtBRL(value)}</td>)}
              <td className="num">{fmtBRL(totalPeriodo)}</td>
            </tr>
            {etapas.length===0 && <tr><td colSpan={meses+2} className="text-center text-muted-foreground py-6">Adicione itens com etapa na Planilha Orçamentária.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------- QCI ---------- */
function QciTab({ orcId, items, subtotal, totalComBdi, orc, onSaved }: any) {
  const { rows, base } = useResumoRows(orcId, items);
  const key = `orc_contrapartida_${orcId}`;
  const [cp, setCp] = useState<number>(0);
  useEffect(() => {
    const saved = Number(orc.contrapartida_pct);
    const legacy = Number(window.localStorage.getItem(key));
    const value = Number.isFinite(saved) && saved >= 0 ? saved : Number.isFinite(legacy) ? legacy : 0;
    const normalized = Math.min(100, Math.max(0, value));
    setCp(normalized);
    if (!(Number.isFinite(saved) && saved >= 0) && Number.isFinite(legacy)) {
      void supabase.from("orcamentos").update({ contrapartida_pct: normalized }).eq("id", orcId);
    }
  }, [key, orc.contrapartida_pct, orcId]);
  const upd = async (v: number) => {
    const n = Math.min(100, Math.max(0, v || 0));
    setCp(n);
    window.localStorage.setItem(key, String(n));
    const { error } = await supabase.from("orcamentos").update({ contrapartida_pct: n }).eq("id", orcId);
    if (error) toast.error(`Não foi possível salvar a contrapartida: ${error.message}`);
    else onSaved();
  };
  const fc = cp / 100, fr = 1 - fc;
  const line = (label: string, total: number, cls = "", pad = 8, pct?: number) => (
    <tr className={cls}><td style={{paddingLeft: pad}}>{label}</td><td className="num">{fmtBRL(total*fr)}</td><td className="num">{fmtBRL(total*fc)}</td><td className="num">{fmtBRL(total)}</td><td className="num">{pct !== undefined ? fmtPct(pct) : ""}</td></tr>
  );
  return (
    <div className="mt-4 space-y-3">
      <div className="flex items-end gap-3">
        <Field label="Contrapartida (%)">
          <div className="relative w-40">
            <Input type="number" min={0} max={100} step="0.01" value={cp} onChange={e => upd(Number(e.target.value))} className="pr-7" />
            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">%</span>
          </div>
        </Field>
        <p className="text-sm text-muted-foreground pb-2">Repasse: {fmtNum(100 - cp)}%</p>
      </div>
      <div className="rounded-lg border bg-card overflow-hidden">
        <table className="budget-table">
          <thead><tr><th>Etapa</th><th className="num">Repasse ({fmtNum(100-cp)}%)</th><th className="num">Contrapartida ({fmtNum(cp)}%)</th><th className="num">Total</th><th className="num">% Obra</th></tr></thead>
          <tbody>
            {rows.map((r, i) => <React.Fragment key={i}>{line(r.label, r.total, r.nivel===0?"font-medium":"", 8 + r.nivel*16, r.total/base)}</React.Fragment>)}
            {line("SUBTOTAL", subtotal, "font-semibold", 8, 1)}
            {line(`BDI (${fmtPct(orc.bdi_pct)})`, totalComBdi - subtotal)}
            {line("TOTAL GERAL", totalComBdi, "bg-primary/10 font-bold")}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return <div><Label className="mb-1 block">{label}</Label>{children}</div>;
}
function Card({ label, value, hint, highlight }: any) {
  return (
    <div className={"rounded-lg border p-4 " + (highlight ? "bg-primary text-primary-foreground border-primary" : "bg-card")}>
      <div className={"text-xs " + (highlight ? "opacity-80" : "text-muted-foreground")}>{label}</div>
      <div className="text-xl font-bold mt-1">{value}</div>
      {hint && <div className={"text-xs mt-1 " + (highlight ? "opacity-80" : "text-muted-foreground")}>{hint}</div>}
    </div>
  );
}

function EtapaEditor({ etapa, draftEtapa = etapa, onDraftChange, onRename, onDelete }: { etapa: string; draftEtapa?: string; onDraftChange?: (n: string) => void; onRename: (n: string) => void; onDelete: (currentLabel: string) => void }) {
  // Divide "1 - Serviços Preliminares" em prefixo "1" + nome "Serviços Preliminares"
  const split = (s: string) => {
    const m = s.trim().match(/^([0-9]+(?:\.[0-9]+)*)\s*[-–:.]?\s*(.*)$/);
    return m ? { code: m[1], name: m[2] } : { code: "", name: s };
  };
  const compose = (nextCode: string, nextName: string) => nextCode.trim() ? `${nextCode.trim()} - ${nextName.trim()}` : nextName.trim();
  const initial = split(draftEtapa);
  const [code, setCode] = useState(initial.code);
  const [name, setName] = useState(initial.name);
  useEffect(() => {
    const next = split(draftEtapa);
    setCode(next.code);
    setName(next.name);
  }, [draftEtapa]);
  const composed = compose(code, name);
  const dirty = composed !== etapa;
  const save = () => { if (dirty) onRename(composed); };
  return (
    <>
      <td className="font-semibold">
        <Input
          value={code}
          onChange={(e) => { setCode(e.target.value); onDraftChange?.(compose(e.target.value, name)); }}
          onBlur={save}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          placeholder="1"
          className="h-8 font-semibold bg-background"
        />
      </td>
      <td colSpan={8} className="font-semibold">
        <div className="flex items-center gap-2">
          <Input
            value={name}
            onChange={(e) => { setName(e.target.value); onDraftChange?.(compose(code, e.target.value)); }}
            onBlur={save}
            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
            placeholder="Nome da etapa"
            className="h-8 font-semibold bg-background"
          />
          {dirty && <Button size="sm" onClick={save}>Salvar</Button>}
          <Button size="sm" variant="ghost" onClick={() => onDelete(composed)} className="text-destructive">
            <Trash2 className="size-4" />
          </Button>
        </div>
      </td>
    </>
  );
}

/* ---------- ADICIONAR ETAPA (MODAL) ---------- */
function AddEtapaDialog({ open, setOpen, onAdd }: { open: boolean; setOpen: (v: boolean) => void; onAdd: (nome: string) => void }) {
  const [item, setItem] = useState("");
  const [descricao, setDescricao] = useState("");
  const submit = () => {
    const nome = item.trim() ? `${item.trim()} - ${descricao.trim()}` : descricao.trim();
    if (!nome) return toast.error("Informe ao menos a descrição");
    onAdd(nome);
    setItem(""); setDescricao(""); setOpen(false);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="secondary"><Plus className="mr-1 size-4"/>Etapa</Button></DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Adicionar etapa</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <Field label="Item nº (prefixo hierárquico)">
            <Input value={item} onChange={(e)=>setItem(e.target.value)} placeholder="Ex.: 1" />
          </Field>
          <Field label="Descrição">
            <Input value={descricao} onChange={(e)=>setDescricao(e.target.value)} placeholder="Ex.: Serviços Preliminares" onKeyDown={(e)=>{ if(e.key==='Enter') submit(); }} />
          </Field>
        </div>
        <DialogFooter><Button onClick={submit}>Adicionar etapa</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------- CONFIRMAÇÃO DE EXCLUSÃO ---------- */
function ConfirmDialog({ open, title, message, onCancel, onConfirm }: { open: boolean; title: string; message: string; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o)=>{ if (!o) onCancel(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">{message}</p>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Cancelar</Button>
          <Button variant="destructive" onClick={onConfirm}>Excluir</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------- RELATÓRIO ---------- */
const RELATORIO_TABS = [
  { key: "capa", label: "Dados Gerais" },
  { key: "encargos", label: "Encargos" },
  { key: "bdi", label: "BDI" },
  { key: "composicao", label: "Composições analíticas" },
  { key: "planilha", label: "Planilha Orçamentária" },
  { key: "abc", label: "Curva ABC" },
  { key: "memoria", label: "Memória de Cálculo" },
  { key: "resumo", label: "Resumo" },
  { key: "cronograma", label: "Cronograma F/F" },
  { key: "qci", label: "QCI" },
];

function RelatorioTab({ orc, orcId, items, bdis = [], subtotal, totalEncargos, totalComBdi, transferegovOnly = false }: any) {
  const [sel, setSel] = useState<Record<string, boolean>>(
    Object.fromEntries(RELATORIO_TABS.map(t => [t.key, t.key !== "composicao"]))
  );
  const reportBdis = (bdis.length ? bdis : [{
    id: "legacy",
    nome: "BDI padrão",
    bdi_pct: orc.bdi_pct,
    bdi_ac: orc.bdi_ac,
    bdi_s: orc.bdi_s,
    bdi_r: orc.bdi_r,
    bdi_g: orc.bdi_g,
    bdi_l: orc.bdi_l,
    bdi_cf: orc.bdi_cf,
    bdi_pis: orc.bdi_pis,
    bdi_cofins: orc.bdi_cofins,
    bdi_tax_inss: orc.bdi_tax_inss,
    bdi_tax_estadual: orc.bdi_tax_estadual,
    bdi_iss: orc.bdi_iss,
  }]) as Partial<BdiProfile>[];
  const isBdiIncomplete = (profile: Partial<BdiProfile>) => {
    const required = [profile.bdi_cf, profile.bdi_pis, profile.bdi_cofins, profile.bdi_tax_inss, profile.bdi_tax_estadual, profile.bdi_iss];
    const taxSum = required.slice(1).reduce((sum: number, value: unknown) => sum + (Number(value) || 0), 0);
    return required.some((value: unknown) => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) || Number(value) < 0) || taxSum >= 100;
  };
  const bdiIncomplete = reportBdis.some(isBdiIncomplete);
  const [etapasExtra] = useEtapasExtra(orcId);
  const [somenteProprias, setSomenteProprias] = useState(false);
  const [analiticas, setAnaliticas] = useState<any[]>([]);
  const [analiticasLoading, setAnaliticasLoading] = useState(false);
  const [analiticasError, setAnaliticasError] = useState<string | null>(null);
  const [analiticasConflicts, setAnaliticasConflicts] = useState<any[]>([]);
  const [analiticasRetry, setAnaliticasRetry] = useState(0);
  const [pleEvents, setPleEvents] = useState<any[]>([]);
  const [pleFronts, setPleFronts] = useState<any[]>([]);
  const [pleAllocations, setPleAllocations] = useState<any[]>([]);
  useEffect(() => {
    (async () => {
      const [events, fronts, allocations] = await Promise.all([
        (supabase as any).from("orcamento_eventos").select("id,numero,titulo").eq("orcamento_id", orcId).order("numero"),
        (supabase as any).from("orcamento_frentes").select("id,numero,nome").eq("orcamento_id", orcId).order("numero"),
        (supabase as any).from("orcamento_item_frentes").select("item_id,frente_id,quantidade,mes_conclusao").eq("orcamento_id", orcId),
      ]);
      setPleEvents(events.data ?? []);
      setPleFronts(fronts.data ?? []);
      setPleAllocations(allocations.data ?? []);
    })();
  }, [orcId]);
  useEffect(() => {
    if (!sel.composicao) {
      setAnaliticasLoading(false);
      setAnaliticasError(null);
      setAnaliticas([]);
      return;
    }
    let cancelled = false;
    const mes = parseRef(orc.ref_precos).mes || "";
    const regime = orc.regime === "desonerado" ? "desonerado" : "nao_desonerado";
    const normalizeCode = (code: unknown) => String(code ?? "").trim().replace(/^0+(?=\d)/, "") || "0";
    const agrupadas = new Map<string, { item: Item; prices: Map<string, number>; budgetItems: Set<string> }>();
    for (const item of (items as Item[]).filter(i => i.fonte && i.codigo && (!somenteProprias || ["PRÓPRIA", "PROPRIA"].includes(String(i.fonte).toUpperCase())))) {
      const fonte = String(item.fonte).trim().toUpperCase();
      const codigo = String(item.codigo).trim();
      const key = JSON.stringify([fonte, codigo, mes, regime]);
      const price = Number(item.preco_unitario ?? 0);
      const priceKey = Number.isFinite(price) ? price.toFixed(4) : "0.0000";
      const current = agrupadas.get(key);
      if (current) {
        current.prices.set(priceKey, price);
        current.budgetItems.add(String(item.item || item.id));
      } else {
        agrupadas.set(key, { item, prices: new Map([[priceKey, price]]), budgetItems: new Set([String(item.item || item.id)]) });
      }
    }
    const composicoes = Array.from(agrupadas.values());
    setAnaliticasConflicts(composicoes
      .filter(group => group.prices.size > 1)
      .map(group => ({ fonte: group.item.fonte, codigo: group.item.codigo, prices: Array.from(group.prices.values()), items: Array.from(group.budgetItems) })));
    setAnaliticasLoading(true);
    setAnaliticasError(null);
    setAnaliticas([]);
    const loadComposition = async (item: Item) => {
      const db = supabase as any;
      const precoOriginal = Number((item as any).preco_unitario_original ?? item.preco_unitario ?? 0);
      const fatorConfigurado = Number((item as any).fator_preco_licitado);
      const fatorPrecoLicitado = Number.isFinite(fatorConfigurado)
        ? fatorConfigurado
        : precoOriginal > 0 ? Number(item.preco_unitario ?? 0) / precoOriginal : 1;
      const { data: rows, error: rowsError } = await db.from("catalogo_composicao_itens")
        .select("tipo_item,codigo_item,coeficiente,fonte_item,cotacao_id")
        .eq("fonte", item.fonte)
        .eq("codigo_composicao", item.codigo);
      if (rowsError) throw new Error(`Erro ao carregar ${item.fonte} ${item.codigo}: ${rowsError.message}`);
      if (!rows?.length) return [];

      const quoteRows = rows.filter((row: any) => Boolean(row.cotacao_id) || String(row.fonte_item || "").toUpperCase() === "COTAÇÃO" || String(row.tipo_item || "").toUpperCase() === "COTACAO" || /^COT[-_]/i.test(String(row.codigo_item || "")));
      const quoteIds = Array.from(new Set(quoteRows.map((row: any) => row.cotacao_id).filter(Boolean)));
      const quoteCodes = Array.from(new Set(quoteRows.map((row: any) => String(row.codigo_item || "")).filter(Boolean)));
      const [{ data: quoteById }, { data: quoteByCode }] = await Promise.all([
        quoteIds.length ? db.from("cotacoes_empresa").select("id,codigo,descricao,unidade,tipo_item").in("id", quoteIds) : Promise.resolve({ data: [] }),
        quoteCodes.length ? db.from("cotacoes_empresa").select("id,codigo,descricao,unidade,tipo_item").in("codigo", quoteCodes) : Promise.resolve({ data: [] }),
      ]);
      const quotes = new Map<string, any>();
      [...(quoteById ?? []), ...(quoteByCode ?? [])].forEach((quote: any) => {
        if (quote.id) quotes.set(`id:${quote.id}`, quote);
        if (quote.codigo) quotes.set(`codigo:${String(quote.codigo)}`, quote);
      });
      const codes: string[] = Array.from(new Set(rows.map((row: any) => String(row.codigo_item))));
      const codesLookup = Array.from(new Set(codes.flatMap(code => [code, code.padStart(8, "0")])));
      const fontesItens = Array.from(new Set(rows.filter((row: any) => !quoteRows.includes(row)).map((row: any) => String(row.fonte_item || item.fonte))));
      const [{ data: insumoMeta, error: insumoError }, { data: composicaoMeta, error: composicaoError }] = await Promise.all([
        db.from("catalogo_insumos").select("codigo,descricao,unidade,fonte").in("fonte", fontesItens).in("codigo", codesLookup),
        db.from("catalogo_composicoes").select("codigo,descricao,unidade,fonte").in("fonte", fontesItens).in("codigo", codesLookup),
      ]);
      if (insumoError || composicaoError) throw new Error(`Erro ao carregar descrições de ${item.fonte} ${item.codigo}: ${(insumoError || composicaoError).message}`);
      const meta = new Map<string, { descricao?: string; unidade?: string }>(
        [...(insumoMeta ?? []), ...(composicaoMeta ?? [])].map((row: any) => [`${row.fonte}:${normalizeCode(row.codigo)}`, row] as const),
      );
      const col = regime === "desonerado" ? "preco_desonerado" : "preco_nao_desonerado";
      const uf = String((item as any).uf_precos || priceUfOf(orc)).toUpperCase();
      const { data: priceRows, error: priceError } = await db.from("precos_historicos_insumos")
        .select(`codigo_insumo,fonte,uf,${col}`)
        .in("fonte", fontesItens.length ? fontesItens : ["__none__"])
        .in("codigo_insumo", codesLookup)
        .in("uf", [uf, "BR"])
        .eq("mes_ref", mes);
      if (priceError) throw new Error(`Erro ao carregar preços de ${item.fonte} ${item.codigo}: ${priceError.message}`);
      const prices = new Map<string, number>();
      for (const priceRow of priceRows ?? []) {
        const key = `${priceRow.fonte}:${normalizeCode(priceRow.codigo_insumo)}`;
        const isPreferredUf = String(priceRow.uf).toUpperCase() === uf;
        if (!prices.has(key) || isPreferredUf) prices.set(key, Number(priceRow[col] ?? 0));
      }

      const priceCache = new Map<string, Promise<number>>();
      const detailRows = await Promise.all(rows.map(async (row: any) => {
        const fonteItem = String(row.fonte_item || item.fonte);
        const codeKey = normalizeCode(row.codigo_item);
        const quote = (row.cotacao_id ? quotes.get(`id:${row.cotacao_id}`) : null) ?? quotes.get(`codigo:${String(row.codigo_item)}`);
        const metadata = quote ?? meta.get(`${fonteItem}:${codeKey}`) ?? {};
        let price = prices.get(`${fonteItem}:${codeKey}`) ?? 0;
        if (quote) {
          const cacheKey = `cotacao:${quote.id}:${regime}`;
          if (!priceCache.has(cacheKey)) {
            priceCache.set(cacheKey, db.rpc("calcular_cotacao", { p_cotacao_id: quote.id }).then(({ data, error }: any) => {
              if (error) throw new Error(`Erro ao calcular cotação ${quote.codigo || quote.id}: ${error.message}`);
              return Number(data ?? 0);
            }));
          }
          price = await priceCache.get(cacheKey)!;
        } else if (String(row.tipo_item).toUpperCase() === "COMPOSICAO") {
          const cacheKey = `composicao:${fonteItem}:${row.codigo_item}:${uf}:${mes}:${regime}`;
          if (!priceCache.has(cacheKey)) {
            priceCache.set(cacheKey, db.rpc("calcular_custo_composicao", {
              p_fonte: fonteItem, p_codigo: String(row.codigo_item), p_uf: uf, p_mes_ref: mes, p_regime: regime,
            }).then(({ data, error }: any) => {
              if (error) throw new Error(`Erro ao calcular ${fonteItem} ${row.codigo_item}: ${error.message}`);
              return Number(data ?? 0);
            }));
          }
          price = await priceCache.get(cacheKey)!;
        }
        price *= fatorPrecoLicitado;
        const subtotal = Math.round((Number(row.coeficiente ?? 0) * price + Number.EPSILON) * 100) / 100;
        return { composicao: item.codigo, fonte: item.fonte, ...row, fonte_item: quote ? "COTAÇÃO" : fonteItem, descricao: metadata.descricao ?? row.codigo_item ?? "", unidade: metadata.unidade ?? "", preco_unitario: price, subtotal, isParent: false };
      }));
      const subtotalAnaliticoUnitario = detailRows.reduce((sum, row) => sum + Number(row.subtotal ?? 0), 0);
      const fatorAplicado = Number((item as any).fator_preco_licitado);
      const subtotalComposicao = Number.isFinite(fatorAplicado)
        ? Math.round(Number(item.preco_unitario ?? 0) * 100) / 100
        : subtotalAnaliticoUnitario;
      return [
        { composicao: item.codigo, fonte: item.fonte, codigo_item: "", tipo_item: "ITEM DO ORÇAMENTO", coeficiente: "", descricao: item.descricao ?? "", unidade: item.unidade ?? "", preco_unitario: Number(item.preco_unitario ?? 0), subtotal: subtotalComposicao, isParent: true },
        ...detailRows,
      ];
    };
    (async () => {
      try {
        const loaded: any[][] = new Array(composicoes.length);
        let next = 0;
        const worker = async () => {
          while (next < composicoes.length) {
            const index = next++;
            loaded[index] = await loadComposition(composicoes[index].item);
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, composicoes.length) }, worker));
        if (!cancelled) setAnaliticas(loaded.flat());
      } catch (error) {
        if (!cancelled) {
          setAnaliticasError(error instanceof Error ? error.message : "Erro ao carregar composições analíticas.");
          setAnaliticas([]);
        }
      } finally {
        if (!cancelled) setAnaliticasLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [items, somenteProprias, orc.ref_precos, orc.uf, orc.uf_precos, orc.regime, analiticasRetry, sel.composicao]);
  const etapasExistentes = useMemo(() => {
    const set = new Set<string>();
    (items as Item[]).forEach(i => { if (i.etapa) set.add(i.etapa); });
    etapasExtra.forEach((e: string) => set.add(e));
    return Array.from(set);
  }, [items, etapasExtra]);
  const groups = useMemo(() => groupItemsByEtapa(items, etapasExistentes), [items, etapasExistentes]);

  const totalGrupoComHierarquia = (groups: Record<string, { label: string; list: Item[] }>, etapa: string, bdiPct: number) => {
    const group = groups[etapa];
    if (!group) return 0;
    const prefix = prefixOf(group.label);
    const groupItems = prefix
      ? Object.values(groups)
        .filter(candidate => {
          const candidatePrefix = prefixOf(candidate.label);
          return candidatePrefix === prefix || candidatePrefix.startsWith(`${prefix}.`);
        })
        .flatMap(candidate => candidate.list)
      : group.list;
    return groupItems.reduce((sum, item) => sum + Number(item.quantidade) * Number(item.preco_unitario) * (1 + bdiPct), 0);
  };
  const { rows: qciSummaryRows, base: qciBase } = useResumoRows(orcId, items);

  const toggle = (k: string) => setSel(prev => ({ ...prev, [k]: !prev[k] }));
  const all = (v: boolean) => setSel(Object.fromEntries(RELATORIO_TABS.map(t => [t.key, v])));

  const sections = () => {
    const out: { key: string; title: string; rows: (string|number)[][] }[] = [];
    const bdiPct = Number(orc.bdi_pct);
    if (sel.capa) out.push({ key: "capa", title: "Dados Gerais", rows: [
      ["Nome", orc.nome ?? ""], ["Contrato", orc.contrato ?? ""], ["Município", orc.municipio ?? orc.localizacao ?? ""], ["UF do empreendimento", orc.uf ?? ""], ["UF da base de preços", priceUfOf(orc)],
      ["Órgão", orc.orgao ?? ""], ["Referência de Preços", fmtRef(orc.ref_precos)], ["Regime tributário", orc.regime === "desonerado" ? "Desonerado" : "Não desonerado"], ["Engenheiro", orc.engenheiro ?? ""],
      ["CREA", orc.crea ?? ""], ["Objeto", orc.objeto ?? ""],
    ]});
    if (sel.encargos) {
      const encargosRows = getEncargosDetalhes(orc);
      const encargosTotals = getEncargosTotais(encargosRows);
      const rows: (string | number)[][] = [["Item", "Discriminação", "Horista (%)", "Mensalista (%)"]];
      encargosRows.forEach(row => {
        if (row.grupo) {
          rows.push([row.item, row.descricao, encargosTotals.groups[row.grupo].horista, encargosTotals.groups[row.grupo].mensalista]);
        } else {
          rows.push([row.item, row.descricao, typeof row.horista === "string" ? row.horista : Number(row.horista), typeof row.mensalista === "string" ? row.mensalista : Number(row.mensalista)]);
        }
      });
      rows.push(["", "TOTAL GERAL", encargosTotals.geral.horista, encargosTotals.geral.mensalista]);
      out.push({ key: "encargos", title: "Encargos Sociais", rows });
    }
    if (sel.bdi) reportBdis.forEach((profile) => {
      const bdiPct = Number(profile.bdi_pct ?? 0);
      const bdiAc = Number(profile.bdi_ac ?? 5.5);
      const bdiMi = Number(profile.bdi_s ?? 2.07) + Number(profile.bdi_r ?? 0) + Number(profile.bdi_g ?? 0);
      const bdiCf = profile.bdi_cf == null ? null : Number(profile.bdi_cf);
      const bdiMc = Number(profile.bdi_l ?? 6.38);
      const taxFields = [profile.bdi_pis, profile.bdi_cofins, profile.bdi_tax_inss, profile.bdi_tax_estadual, profile.bdi_iss];
      const tributos = taxFields.some((value) => value == null)
        ? null
        : taxFields.reduce<number>((sum, value) => sum + Number(value), 0);
      const federaisFields = [profile.bdi_pis, profile.bdi_cofins, profile.bdi_tax_inss];
      const federais = federaisFields.some((value) => value == null)
        ? null
        : federaisFields.reduce<number>((sum, value) => sum + Number(value), 0);
      const pctText = (value: number) => `${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
      const pctOrPending = (value: number | null) => value == null ? "Pendente" : pctText(value);
      const pis = profile.bdi_pis == null ? null : Number(profile.bdi_pis);
      const cofins = profile.bdi_cofins == null ? null : Number(profile.bdi_cofins);
      const inssTributario = profile.bdi_tax_inss == null ? null : Number(profile.bdi_tax_inss);
      const estadual = profile.bdi_tax_estadual == null ? null : Number(profile.bdi_tax_estadual);
      const iss = profile.bdi_iss == null ? null : Number(profile.bdi_iss);
      const bdiTitulo = `QUADRO DE COMPOSIÇÃO DA TAXA DE BDI — ${String(profile.nome || "BDI padrão")} — ${orc.regime === "desonerado" ? "COM" : "SEM"} DESONERAÇÃO`;
      out.push({ key: "bdi", title: `BDI - ${String(profile.nome || "BDI padrão")}`, rows: [
        [bdiTitulo, ""],
        ["COMPOSIÇÃO DO CUSTO INDIRETO (CI) QUE INCIDE SOBRE OS CUSTOS DIRETOS (CD)", ""],
        ["DISCRIMINAÇÃO DOS CUSTOS INDIRETOS (CI)", "PORCENTAGEM (%) ADOTADA"],
        ["Custo de Administração Central - AC", pctText(bdiAc)],
        ["Custo de Margem de Incerteza do Empreendimento (Seguros, Riscos e Garantias) - MI", pctText(bdiMi)],
        ["Custo Financeiro - CF", pctOrPending(bdiCf)],
        ["COMPOSIÇÃO DO CUSTO INDIRETO (CI) QUE INCIDE SOBRE O PREÇO TOTAL DA OBRA (PT)", ""],
        ["DISCRIMINAÇÃO DOS CUSTOS INDIRETOS (CI)", "PORCENTAGEM (%) ADOTADA"],
        ["Custos Tributários - total - T", pctOrPending(tributos)],
        ["           Tributários Federais", pctOrPending(federais)],
        ["           Tributários Estaduais", pctOrPending(estadual)],
        ["           Tributários Municipais", pctOrPending(iss)],
        ["Margem de Contribuição Bruta (Benefício ou Lucro) - MC", pctText(bdiMc)],
        ["Fórmula do BDI", "Onde:"],
        ["BDI = {(1+AC+MI) × (1+CF) × (1+MC) ÷ (1-T) - 1} × 100", "BDI: Taxa de BDI"],
        ["", "AC: Taxa de administração central"],
        ["", "MI: Taxa de margem de incerteza (risco) do empreendimento"],
        ["", "CF: Taxa referente aos custos financeiros"],
        ["", "T: Taxa referente aos tributos municipais, estaduais e federais"],
        ["", "MC: Taxa referente à margem de contribuição (lucro ou benefício)"],
        ["TAXA DE BDI (BDI):", fmtPct(bdiPct)],
        ["", ""],
        ["CUSTOS TRIBUTÁRIOS", ""],
        ["TIPO DE IMPOSTO", "ALÍQUOTA (%)"],
        ["PIS - Programa de Integração Social", pctOrPending(pis)],
        ["COFINS - Financiamento da Seguridade Social", pctOrPending(cofins)],
        ["INSS - Previdência Social", pctOrPending(inssTributario)],
        ["SUB-TOTAL", pctOrPending(federais)],
        ["ISS - Imposto Sobre Serviço", pctOrPending(iss)],
        ["Tributos estaduais", pctOrPending(estadual)],
        ["TOTAL", pctOrPending(tributos)],
        ["", ""],
        ["ARRECADAÇÕES", ""],
        ["TOTAL GERAL", pctOrPending(tributos)],
        ["A taxa de tributos é calculada pela soma de PIS, COFINS, INSS, tributos estaduais e ISS.", ""],
      ] });
    });
    if (sel.composicao) {
      out.push({ key: "composicao", title: "Composições", rows: [
        ["Tipo","Fonte","Código","Descrição","Un.","Coef.",`Preço Unit. (${orc.regime === "desonerado" ? "Desonerado" : "Não desonerado"})`,"Subtotal"],
        ...(analiticas.length ? analiticas.map(r => [
          r.isParent ? `COMPOSIÇÃO (${r.fonte})` : String(r.tipo_item ?? "INSUMO").toUpperCase(),
          r.isParent ? r.fonte : (r.fonte_item || r.fonte || ""),
          r.isParent ? r.composicao : r.codigo_item,
          r.descricao ?? "",
          r.unidade ?? "",
          r.isParent ? "" : Number(r.coeficiente),
          r.isParent ? "" : Number(r.preco_unitario ?? 0),
          Number(r.subtotal ?? 0),
        ]) : [["—", "—", "—", "Nenhuma composição analítica encontrada para os itens do orçamento.", "", "", "", ""]]),
      ]});
    }
    if (sel.planilha) {
      const rows: (string|number)[][] = [["Item","Fonte","Código","Descrição","Un.","Quant.","Preço Unit.","Preço Unit. c/ BDI","Total"]];
      Object.entries(groups).forEach(([etapaKey, g]) => {
        const totalG = totalGrupoComHierarquia(groups, etapaKey, bdiPct);
        const etapa = splitEtapaLabel(g.label);
        rows.push([etapa.item, "", "", etapa.descricao, "", "", "", "", totalG.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })]);
        g.list.forEach(i => {
          const pu = Number(i.preco_unitario); const puBdi = pu*(1+bdiPct);
          rows.push([i.item ?? "", i.fonte ?? "", i.codigo ?? "", i.descricao, i.unidade ?? "", Number(i.quantidade), pu, puBdi, Number(i.quantidade)*puBdi]);
        });
      });
      rows.push(["", "", "", "", "", "", "", "TOTAL c/ BDI", totalComBdi]);
      out.push({ key: "planilha", title: "Planilha Orçamentária", rows });
    }
    
    if (sel.memoria) {
      const rows: (string|number)[][] = [["Item","Serviço / Descrição","Vez","X1","X2","Y1","Y2","Z1","Z2","Parcial","Total","Geral","Un."]];
      Object.values(groups).forEach(g => {
        const etapa = splitEtapaLabel(g.label);
        rows.push([etapa.item, etapa.descricao, "", "", "", "", "", "", "", "", "", "", ""]);
        g.list.forEach(i => {
          // Linha Pai
          rows.push([i.item ?? "", i.descricao, "", "", "", "", "", "", "", "", "", Number(i.quantidade), i.unidade ?? ""]);
          // Linhas Filhas (Mems)
          const mems = i.memoria || [];
          mems.forEach((m: any) => {
             const fDim = (d1: number, d2: number) => { if (d1 + d2 === 0) return 1; if (d2 !== 0) return (d1 + d2) / 2; return d1; };
             const p = round2(fDim(m.x1, m.x2) * fDim(m.y1, m.y2) * fDim(m.z1, m.z2));
             rows.push(["", m.descricao, Number(m.vez), Number(m.x1), Number(m.x2), Number(m.y1), Number(m.y2), Number(m.z1), Number(m.z2), p, round2(p * Number(m.vez)), "", ""]);
          });
        });
      });
      out.push({ key: "memoria", title: "Memória de Cálculo", rows });
    }
    
    if (sel.abc) {
      const rows: (string|number)[][] = [["Item","Grupo","Fonte","Código","Descrição","Un.","Qtd","Preço Unit S/BDI","Preço Unit C/BDI","Total","Peso %","Peso Acum %"]];
      const map = new Map<string, any>();
      items.filter((i: any) => i.quantidade > 0 && i.preco_unitario > 0).forEach((i: any) => {
        const key = (i.codigo || i.descricao).trim().toUpperCase();
        if (map.has(key)) {
          const existing = map.get(key);
          existing.quantidade += Number(i.quantidade);
        } else {
          map.set(key, { ...i, quantidade: Number(i.quantidade) });
        }
      });

      const list = Array.from(map.values()).map((i: any) => {
        const itemBdiPct = Number(bdis.find((bdi: BdiProfile) => bdi.id === i.bdi_id)?.bdi_pct ?? bdiPct);
        const precoCBdi = i.preco_unitario * (1+itemBdiPct);
        const total = i.quantidade * precoCBdi;
        return { ...i, precoCBdi, total };
      });

      list.sort((a: any, b: any) => b.total - a.total);
      const totalOrcamento = list.reduce((sum: number, i: any) => sum + i.total, 0);

      let acumulado = 0;
      list.forEach((i: any, index: number) => {
        const peso = (i.total / totalOrcamento) * 100;
        acumulado += peso;
        const grupo = acumulado <= 80 ? "A" : acumulado <= 95 ? "B" : "C";
        rows.push([index + 1, grupo, i.fonte ?? "", i.codigo ?? "", i.descricao, i.unidade ?? "", Number(i.quantidade), Number(i.preco_unitario), Number(i.precoCBdi), Number(i.total), Number(peso.toFixed(2)), Number(acumulado.toFixed(2))]);
      });
      
      rows.push(["", "", "", "", "TOTAL GERAL CURVA ABC", "", "", "", "", totalOrcamento, 100, ""]);
      out.push({ key: "abc", title: "Curva ABC", rows });
    }

    if (sel.resumo) {
      const grouped = Object.entries(groups).map(([etapa, group]) => ({
        label: group.label,
        total: totalEtapaComDescendentes(groups, etapa),
        nivel: prefixOf(group.label).split(".").filter(Boolean).length,
      }));
      const tot = grouped.filter(group => group.nivel <= 1).reduce((sum, group) => sum + group.total, 0) || 1;
      const rows: (string|number)[][] = [["Etapa","Total","% Obra"]];
      grouped.forEach(group => rows.push([group.label, group.total, `${(group.total/tot*100).toFixed(2)}%`]));
      rows.push(["SUBTOTAL", subtotal, "100,00%"]);
      rows.push([`BDI (${fmtPct(bdiPct)})`, totalComBdi - subtotal, ""]);
      rows.push(["TOTAL GERAL", totalComBdi, ""]);
      out.push({ key: "resumo", title: "Resumo", rows });
    }
    if (sel.cronograma) {
      const entries = Object.entries(groups).filter(([, g]) => g.label !== "Sem etapa" || g.list.length > 0);
      const prefixEntries = entries.map(([key, g]) => ({ key, label: g.label, prefix: prefixOf(g.label), group: g }));
      const leaves = prefixEntries.filter(entry => !prefixEntries.some(other => other.prefix && other.prefix !== entry.prefix && other.prefix.startsWith(entry.prefix + ".")));
      const totalLeaf = (entry: typeof prefixEntries[number]) => entry.group.list.reduce((s, i) => s + Number(i.quantidade) * Number(i.preco_unitario) * (1 + bdiPct), 0);
      const totalFor = (entry: typeof prefixEntries[number]) => {
        const descendants = leaves.filter(leaf => !entry.prefix || leaf.prefix === entry.prefix || leaf.prefix.startsWith(entry.prefix + "."));
        return descendants.reduce((s, leaf) => s + totalLeaf(leaf), 0);
      };
      const percentFor = (entry: typeof prefixEntries[number], mes: number) => {
        const descendants = leaves.filter(leaf => !entry.prefix || leaf.prefix === entry.prefix || leaf.prefix.startsWith(entry.prefix + "."));
        const total = descendants.reduce((s, leaf) => s + totalLeaf(leaf), 0);
        if (!total) return 0;
        return descendants.reduce((s, leaf) => s + totalLeaf(leaf) * Number(crono[leaf.label]?.[mes] ?? 0), 0) / total;
      };
      const monthPairs = (entry: typeof prefixEntries[number]) => Array.from({ length: cronoMeses }, (_, i) => {
        const percent = percentFor(entry, i + 1);
        return [totalFor(entry) * percent, percent];
      }).flat();
      const header = ["Item", "Descrição", "Total", "Peso %", ...Array.from({ length: cronoMeses }, (_, i) => [`M${i + 1}`, "" ]).flat()];
      const subheader = ["", "", "", "", ...Array.from({ length: cronoMeses }, () => ["Valor (R$)", "%"]).flat()];
      const cronogramaRows: (string|number)[][] = [header, subheader];
      prefixEntries.forEach(entry => {
        const total = totalFor(entry);
        const pairs = monthPairs(entry);
        cronogramaRows.push([entry.label.split(/\s[-–:]\s/)[0] || entry.label, entry.label.replace(/^\s*\d+(?:\.\d+)*\s*[-–:]?\s*/, ""), total, totalComBdi ? (total / totalComBdi) * 100 : 0, ...pairs.map((value, index) => index % 2 === 1 ? value * 100 : value)]);
      });
      const periodValues = Array.from({ length: cronoMeses }, (_, i) => leaves.reduce((s, leaf) => s + totalLeaf(leaf) * Number(crono[leaf.label]?.[i + 1] ?? 0), 0));
      const periodTotal = periodValues.reduce((s, value) => s + value, 0);
      const cumulativeValues: number[] = [];
      periodValues.reduce((sum, value, index) => { cumulativeValues[index] = sum + value; return cumulativeValues[index]; }, 0);
      cronogramaRows.push(["", "TOTAL PERÍODO", periodTotal, totalComBdi ? (periodTotal / totalComBdi) * 100 : 0, ...periodValues.flatMap(value => [value, totalComBdi ? (value / totalComBdi) * 100 : 0])]);
      cronogramaRows.push(["", "TOTAL ACUMULADO", "", "", ...cumulativeValues.flatMap(value => [value, totalComBdi ? (value / totalComBdi) * 100 : 0])]);
      out.push({ key: "cronograma", title: "Cronograma F/F", rows: cronogramaRows });
    }
    if (sel.qci) {
      const contrapartidaPct = Math.min(100, Math.max(0, Number(orc.contrapartida_pct) || 0));
      const repassePct = 100 - contrapartidaPct;
      const repasse = (total: number) => total * repassePct / 100;
      const contrapartida = (total: number) => total * contrapartidaPct / 100;
      const qciRows: (string|number)[][] = [[
        "Etapa",
        `Repasse (${fmtNum(repassePct)}%)`,
        `Contrapartida (${fmtNum(contrapartidaPct)}%)`,
        "Total",
        "% Obra",
      ]];
      qciSummaryRows.forEach((row: any) => qciRows.push([
        row.label,
        repasse(row.total),
        contrapartida(row.total),
        row.total,
        qciBase ? row.total / qciBase * 100 : 0,
      ]));
      qciRows.push(["SUBTOTAL", repasse(subtotal), contrapartida(subtotal), subtotal, 100]);
      qciRows.push([`BDI (${fmtPct(bdiPct)})`, repasse(totalComBdi - subtotal), contrapartida(totalComBdi - subtotal), totalComBdi - subtotal, ""]);
      qciRows.push(["TOTAL GERAL", repasse(totalComBdi), contrapartida(totalComBdi), totalComBdi, ""]);
      out.push({ key: "qci", title: "QCI", rows: qciRows });
    }
    return out;
  };

  const exportXlsx = async () => {
    if (sel.bdi && bdiIncomplete) return toast.error("Para exportar o relatório BDI, preencha e salve todos os componentes na aba BDI.");
    const XLSX = await import("xlsx-js-style");
    const wb = XLSX.utils.book_new();
    const secs = sections();
    
    if (secs.length === 0) return toast.error("Selecione ao menos uma aba");

    const usedSheetNames = new Set<string>();
    secs.forEach(s => {
      const headerInfo: any[][] = [];
      if (orc.orgao) headerInfo.push(['CONCEDENTE / ÓRGÃO:', orc.orgao]);
      if (orc.municipio || orc.localizacao) headerInfo.push(['MUNICÍPIO / UF DO EMPREENDIMENTO:', `${orc.municipio || orc.localizacao || ''} - ${orc.uf || ''}`]);
      if (orc.contrato) headerInfo.push(['CONTRATO:', orc.contrato]);
      if (orc.nome) headerInfo.push(['OBRA:', orc.nome.toUpperCase()]);
      if (orc.ref_precos) headerInfo.push(['DATA BASE:', orc.ref_precos.split('|')[1] || orc.ref_precos]);
      headerInfo.push(['DESONERAÇÃO:', orc.regime === "desonerado" ? "SIM" : "NÃO"]);
      headerInfo.push([]); // blank line
      headerInfo.push([s.title.toUpperCase()]); // Title of the sheet
      
      const titleRowIndex = headerInfo.length - 1;

      // A legenda da Curva ABC fica fora do corpo da tabela, em uma área
      // discreta entre o título da seção e o cabeçalho dos dados.
      const abcLegendRows: any[][] = s.key === "abc" ? [
        ["Legenda", "A", "até 80%", "", "B", "80% a 95%", "", "C", "acima de 95%"],
      ] : [];
      const finalRows = [...headerInfo, ...abcLegendRows, ...s.rows];
      const ws = XLSX.utils.aoa_to_sheet(finalRows);

      const lastCol = Math.max(0, (s.rows[0]?.length ?? 1) - 1);
      const cell = (r: number, c: number) => ws[XLSX.utils.encode_cell({ r, c })] as any;
      const setStyle = (r: number, c: number, style: any) => {
        const ref = XLSX.utils.encode_cell({ r, c });
        // aoa_to_sheet não cria células para posições vazias. Criamos essas
        // células para que a faixa de cor da etapa ocupe a linha inteira.
        if (!ws[ref]) ws[ref] = { v: "", t: "s" };
        const target = ws[ref] as any;
        target.s = { ...(target.s || {}), ...style };
      };
      const blue = "1F3864";
      const rootFill = "D6E0EC";
      const subFill = "EFF3F7";
      const totalFill = "DCE6F1";
      const border = { style: "thin", color: { rgb: "B7C3D0" } };
      const allBorders = { top: border, bottom: border, left: border, right: border };

      // Metadados, título, cabeçalho e linhas de etapa seguem a mesma
      // hierarquia visual do PDF.
      for (let r = 0; r < titleRowIndex; r++) {
        setStyle(r, 0, { font: { bold: true, color: { rgb: blue } }, alignment: { vertical: "center" } });
        if (cell(r, 1)) setStyle(r, 1, { alignment: { vertical: "center" } });
      }
      for (let c = 0; c <= lastCol; c++) {
        setStyle(titleRowIndex, c, {
          fill: { fgColor: { rgb: blue } },
          font: { bold: true, color: { rgb: "FFFFFF" }, sz: 12 },
          alignment: { horizontal: "center", vertical: "center" },
          border: allBorders,
        });
      }

      abcLegendRows.forEach((row, index) => {
        const legendRow = headerInfo.length + index;
        for (let c = 0; c <= lastCol; c++) {
          setStyle(legendRow, c, {
            fill: { fgColor: { rgb: "FAFAF8" } },
            font: { color: { rgb: "667085" }, sz: 9, italic: c === 0 },
            alignment: { vertical: "center", horizontal: "left" },
            border: { bottom: { style: "hair", color: { rgb: "E5E7EB" } } },
          });
        }
        setStyle(legendRow, 1, { font: { bold: true, color: { rgb: ABC_GROUP_STYLES.A.text }, sz: 9 }, alignment: { horizontal: "center", vertical: "center" } });
        setStyle(legendRow, 4, { font: { bold: true, color: { rgb: ABC_GROUP_STYLES.B.text }, sz: 9 }, alignment: { horizontal: "center", vertical: "center" } });
        setStyle(legendRow, 7, { font: { bold: true, color: { rgb: ABC_GROUP_STYLES.C.text }, sz: 9 }, alignment: { horizontal: "center", vertical: "center" } });
      });

      const hasHead = Array.isArray(s.rows[0]) && typeof s.rows[0][0] === "string" && s.rows.length > 1;
      const headerRows = s.key === "cronograma" ? 2 : 1;
      const dataStart = headerInfo.length + abcLegendRows.length;
      if (hasHead) {
        for (let h = 0; h < headerRows; h++) for (let c = 0; c <= lastCol; c++) {
          setStyle(dataStart + h, c, {
            fill: { fgColor: { rgb: blue } },
            font: { bold: true, color: { rgb: "FFFFFF" } },
            alignment: {
              horizontal: s.key === "qci" && c === 0 || s.key === "cronograma" && c === 1 ? "left" : "center",
              vertical: "center",
              wrapText: true,
            },
            border: allBorders,
          });
        }
      }
      for (let i = 0; i < s.rows.length; i++) {
        const row = s.rows[i] as any[];
        const excelRow = dataStart + i;
        // O cabeçalho já recebeu fundo azul-marinho, fonte branca e
        // alinhamento centralizado acima. Não deixe a regra das linhas de
        // dados sobrescrever esse estilo.
        if (hasHead && i < headerRows) continue;
        const first = String(row[0] ?? "").trim();
        const second = String(row[1] ?? "").trim();
        const third = String(row[2] ?? "").trim();
        const fourth = String(row[3] ?? "").trim();
        const isStage = s.key === "cronograma"
          ? /^\d+$/.test(first)
          : s.key === "planilha"
          ? typeof row[8] === "string" && String(row[8]).trim() !== ""
          : s.key === "memoria"
            ? isMemoryStageRow(row)
            : first !== "" && second === "" && third === "";
        const isCronogramaTotal = s.key === "cronograma" && (second === "TOTAL PERÍODO" || second === "TOTAL ACUMULADO");
        const isTotal = isCronogramaTotal || first === "SUBTOTAL" || first.includes("BDI (") || first === "TOTAL GERAL" || first === "TOTAL PERÍODO" || first === "TOTAL ACUMULADO" || second === "TOTAL PERÍODO" || second === "TOTAL ACUMULADO";
        const isCompositionItem = s.key === "composicao" && first.startsWith("COMPOSIÇÃO (");
        const isEncargoGroup = s.key === "encargos" && ["A", "B", "C", "D"].includes(first);
        const abcGroup = s.key === "abc" && (["A", "B", "C"] as string[]).includes(second) ? second as AbcGroup : null;
        const stageLabel = isStage
          ? [first, s.key === "planilha" ? fourth : s.key === "memoria" ? second : ""].filter(Boolean).join(" ")
          : first;
        const prefix = stageLabel.match(/^([0-9]+(?:\.[0-9]+)*)/);
        const fill = isTotal ? totalFill : (!prefix || !prefix[1].includes(".")) ? rootFill : subFill;
        for (let c = 0; c <= lastCol; c++) {
          const value = row[c];
          const header = hasHead ? String((s.rows[0] as any[])[c] ?? "").toUpperCase() : "";
          const monthBoundary = s.key === "cronograma" && c >= 4 && (c - 4) % 2 === 0;
          const style: any = {
            border: monthBoundary
              ? { ...allBorders, left: { style: "medium", color: { rgb: blue } } }
              : allBorders,
            alignment: { vertical: "center", wrapText: true },
          };
        if (isStage || isTotal || isCompositionItem || isEncargoGroup) style.fill = { fgColor: { rgb: isTotal ? totalFill : rootFill } };
        if (s.key === "cronograma" && isStage) style.fill = { fgColor: { rgb: "FFFFFF" } };
        if (isStage || isTotal || isCompositionItem || isEncargoGroup) style.font = { bold: true, color: { rgb: blue } };
          if (isCronogramaTotal) {
            style.fill = { fgColor: { rgb: totalFill } };
            style.font = { bold: true, italic: false, color: { rgb: blue } };
          }
          if (abcGroup) {
            const abcStyle = ABC_GROUP_STYLES[abcGroup];
            style.fill = { fgColor: { rgb: abcStyle.fill } };
            style.font = { bold: true, color: { rgb: abcStyle.text } };
            if (c === 1) style.alignment = { ...style.alignment, horizontal: "center" };
          }
          if (typeof value === "number") {
            style.numFmt = s.key === "abc" && c === 0 ? "0" : /%/.test(header) ? "0.00" : /(PREÇO|CUSTO|TOTAL|INVESTIMENTO|REPASSE|CONTRAPARTIDA|BDI)/.test(header) ? 'R$ #,##0.00' : "#,##0.0000";
            style.alignment = { ...style.alignment, horizontal: "right" };
          }
          if (s.key === "qci") style.alignment = { ...style.alignment, horizontal: c === 0 ? "left" : "center" };
          if (s.key === "cronograma") style.alignment = { ...style.alignment, horizontal: c === 1 ? "left" : "center" };
          setStyle(excelRow, c, style);
        }
      }
      if (s.key === "cronograma") {
        const cronogramaTotalStyle = {
          fill: { fgColor: { rgb: totalFill } },
          font: { name: "Arial", bold: true, italic: false, color: { rgb: blue }, sz: 11 },
          alignment: { vertical: "center", wrapText: true },
        };
        const cronogramaTotalRows: number[] = [];
        s.rows.forEach((row, index) => {
          const label = String((row as any[])[1] ?? "").trim();
          if (label !== "TOTAL PERÍODO" && label !== "TOTAL ACUMULADO") return;
          cronogramaTotalRows.push(dataStart + index);
          for (let c = 0; c <= lastCol; c++) {
            const monthBoundary = c >= 4 && (c - 4) % 2 === 0;
            setStyle(dataStart + index, c, {
              ...cronogramaTotalStyle,
              border: monthBoundary
                ? { ...allBorders, left: { style: "medium", color: { rgb: blue } } }
                : allBorders,
            });
          }
        });
        (ws as any)["!rows"] = (ws as any)["!rows"] ?? [];
        cronogramaTotalRows.forEach(rowIndex => { (ws as any)["!rows"][rowIndex] = { hpt: 30 }; });
      }

      // Larguras compactas e proporcionais ao conteúdo, sem deixar uma
      // descrição isolada expandir toda a planilha.
      ws['!cols'] = s.key === "bdi"
        ? [{ wch: 84 }, { wch: 38 }]
        : Array.from({ length: lastCol + 1 }, (_, c) => {
            const values = s.rows.map(row => String((row as any[])[c] ?? ""));
            const contentWidth = Math.max(0, ...values.map(value => value.length));
            const descriptionColumn = s.key === "memoria" || s.key === "cronograma" ? 1 : 3;
            const limit = c === 0 ? 18 : c === descriptionColumn ? 42 : 18;
            return { wch: Math.min(limit, Math.max(10, contentWidth + 2)) };
          });
      ws['!rows'] = [{ hpt: 22 }, ...Array.from({ length: finalRows.length - 1 }, () => ({ hpt: 18 }))];
      (ws as any)['!freeze'] = { xSplit: 0, ySplit: dataStart + (hasHead ? headerRows : 0) };
      ws['!merges'] = [
        { s: { r: titleRowIndex, c: 0 }, e: { r: titleRowIndex, c: lastCol } },
        ...(s.key === "bdi" ? s.rows.flatMap((row, index) =>
          row[0] && !row[1] ? [{ s: { r: dataStart + index, c: 0 }, e: { r: dataStart + index, c: 1 } }] : [],
        ) : []),
        ...(s.key === "cronograma" ? [
          { s: { r: dataStart, c: 0 }, e: { r: dataStart + 1, c: 0 } },
          { s: { r: dataStart, c: 1 }, e: { r: dataStart + 1, c: 1 } },
          { s: { r: dataStart, c: 2 }, e: { r: dataStart + 1, c: 2 } },
          { s: { r: dataStart, c: 3 }, e: { r: dataStart + 1, c: 3 } },
          ...Array.from({ length: cronoMeses }, (_, i) => ({ s: { r: dataStart, c: 4 + i * 2 }, e: { r: dataStart, c: 5 + i * 2 } })),
        ] : []),
      ];
      
      const baseSheetName = s.title.substring(0, 31).split('').filter((char) => !'[]*?/\\:'.includes(char)).join('') || "Relatório";
      let safeSheetName = baseSheetName;
      let suffix = 2;
      while (usedSheetNames.has(safeSheetName)) {
        const suffixText = ` (${suffix++})`;
        safeSheetName = `${baseSheetName.substring(0, 31 - suffixText.length)}${suffixText}`;
      }
      usedSheetNames.add(safeSheetName);
      XLSX.utils.book_append_sheet(wb, ws, safeSheetName);
    });
    
    XLSX.writeFile(wb, `${orc.nome || "orcamento"}.xlsx`, { cellStyles: true });
  };

  const exportPdf = async () => {
    try {
      if (sel.bdi && bdiIncomplete) return toast.error("Para exportar o relatório BDI, preencha e salve todos os componentes na aba BDI.");
      const { default: jsPDF } = await import("jspdf");
      const autoTableModule = await import("jspdf-autotable");
      const autoTable = (autoTableModule as any).default ?? (autoTableModule as any).autoTable;
      if (typeof autoTable !== "function") throw new Error("Módulo de tabelas PDF não foi carregado.");
      const secs = sections();
      if (secs.length === 0) return toast.error("Selecione ao menos uma aba");
      const pageOrientation = (section: { key: string }) => section.key === "encargos" || section.key === "bdi" ? "portrait" : "landscape";
      const doc = new jsPDF({ orientation: pageOrientation(secs[0]) });

    secs.forEach((s, idx) => {
      if (idx > 0) doc.addPage("a4", pageOrientation(s));
      
      let headerY = 10;
      doc.setFontSize(8);
      
      const headerInfo = [];
      if (orc.orgao) headerInfo.push({ label: 'CONCEDENTE / ÓRGÃO:', value: orc.orgao });
      if (orc.municipio) headerInfo.push({ label: 'MUNICÍPIO / UF:', value: `${orc.municipio} - ${orc.uf || ''}` });
      headerInfo.push({ label: 'UF DA BASE DE PREÇOS:', value: priceUfOf(orc) });
      if (orc.contrato) headerInfo.push({ label: 'CONTRATO:', value: orc.contrato });
      if (orc.nome) headerInfo.push({ label: 'OBRA:', value: orc.nome.toUpperCase(), isBold: true });
      if (orc.ref_precos) headerInfo.push({ label: 'DATA BASE:', value: orc.ref_precos.split('|')[1] || orc.ref_precos });
      headerInfo.push({ label: 'DESONERAÇÃO:', value: orc.regime === "desonerado" ? "SIM" : "NÃO", isBold: true });

      headerInfo.forEach(info => {
        doc.setFont("helvetica", "bold");
        doc.text(info.label, 14, headerY);
        doc.setFont("helvetica", info.isBold ? "bold" : "normal");
        doc.text(info.value, 50, headerY);
        headerY += 4;
      });

      // Título da seção sem desenho manual: evita incompatibilidades do
      // jsPDF em tabelas longas com quebra de página.
      doc.setTextColor(31, 56, 100);
      doc.setFontSize(10);
      doc.text(s.title.toUpperCase(), doc.internal.pageSize.width / 2, headerY + 4.5, { align: "center" });

      doc.setTextColor(0, 0, 0);

      const tableStartY = s.key === "abc" ? headerY + 15 : headerY + 8;
      if (s.key === "abc") {
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7);
        doc.setTextColor(102, 112, 133);
        doc.text("Legenda: A — até 80% | B — de 80% a 95% | C — acima de 95%", 14, headerY + 11);
        doc.setTextColor(0, 0, 0);
      }

      const hasHead = s.key !== "bdi" && Array.isArray(s.rows[0]) && typeof s.rows[0][0] === "string" && s.rows.length > 1;
      const headerRows = s.key === "cronograma" ? 2 : 1;
      const head = hasHead ? s.rows.slice(0, headerRows).map(r => r.map(String)) : undefined;
      const body = (hasHead ? s.rows.slice(headerRows) : s.rows).map(r =>
        r.map((c, columnIndex) => typeof c === "number"
          ? c.toLocaleString("pt-BR", s.key === "abc" && columnIndex === 0 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })
          : String(c))
      );
      const stageBodyRows = new Set<number>();
      if (hasHead && (s.key === "planilha" || s.key === "memoria")) {
        s.rows.slice(1).forEach((row, index) => {
          const isStageRow = s.key === "planilha"
            ? typeof row[8] === "string" && String(row[8]).trim() !== ""
            : isMemoryStageRow(row);
          if (isStageRow) stageBodyRows.add(index);
        });
      }

      autoTable(doc, { 
        startY: tableStartY,
        head, 
        body, 
        theme: 'grid',
        pageBreak: s.key === "encargos" || s.key === "bdi" ? "avoid" : "auto",
        rowPageBreak: s.key === "encargos" || s.key === "bdi" ? "avoid" : "auto",
        headStyles: { 
          fillColor: [31, 56, 100], 
          textColor: [255, 255, 255], 
          fontSize: 8, 
          fontStyle: 'bold', 
          halign: 'center',
          valign: 'middle'
        },
        bodyStyles: { 
          fontSize: 7, 
          textColor: [0, 0, 0] 
        },
        alternateRowStyles: { 
          fillColor: [255, 255, 255] 
        },
        
        didParseCell: function (data: any) {
          if (s.key === 'qci') {
            data.cell.styles.halign = data.column.index === 0 ? 'left' : 'center';
          }
          if (s.key === 'cronograma') {
            data.cell.styles.halign = data.column.index === 1 ? 'left' : 'center';
          }
          if (s.key === 'cronograma' && data.column.index >= 4 && (data.column.index - 4) % 2 === 0) {
            data.cell.styles.lineWidth = { left: 0.8 };
            data.cell.styles.lineColor = { left: [31, 56, 100] };
          }
          if (data.section === 'body') {
            const firstCol = String(data.row.raw[0] || '').trim();
            const secondCol = String(data.row.raw[1] || '').trim();
            const thirdCol = String(data.row.raw[2] || '').trim();
            const fourthCol = String(data.row.raw[3] || '').trim();
            const isCompositionItem = s.key === 'composicao' && firstCol.startsWith('COMPOSIÇÃO (');
            const isEncargoGroup = s.key === 'encargos' && ['A', 'B', 'C', 'D'].includes(firstCol);
            const abcGroup = s.key === 'abc' && ['A', 'B', 'C'].includes(secondCol) ? secondCol as AbcGroup : null;
            const isBdiColumnHeader = s.key === 'bdi' && ['DISCRIMINAÇÃO DOS CUSTOS INDIRETOS (CI)', 'TIPO DE IMPOSTO'].includes(firstCol);
            const isSubitemMemoria = firstCol === '' && secondCol !== '' && thirdCol !== ''
              && !(s.key === 'cronograma' && (secondCol === "TOTAL PERÍODO" || secondCol === "TOTAL ACUMULADO"));
            const isEtapa = s.key === 'planilha' || s.key === 'memoria'
              ? stageBodyRows.has(data.row.index)
              : firstCol !== '' && (secondCol === '' || (s.key === 'cronograma' && /^\d+$/.test(firstCol)));
            const stageLabel = isEtapa
              ? [firstCol, s.key === 'planilha' ? fourthCol : s.key === 'memoria' ? secondCol : ''].filter(Boolean).join(' ')
              : firstCol;
            const isCronogramaTotal = s.key === 'cronograma' && (secondCol === "TOTAL PERÍODO" || secondCol === "TOTAL ACUMULADO");
            const isTotais = isCronogramaTotal || firstCol === "SUBTOTAL" || firstCol.includes("BDI (") || firstCol === "TOTAL GERAL" || firstCol === "TOTAL PERÍODO" || firstCol === "TOTAL ACUMULADO" || secondCol === "TOTAL PERÍODO" || secondCol === "TOTAL ACUMULADO";

            if (isEtapa || firstCol === "Sem etapa" || stageLabel === "Sem etapa" || isTotais || isCompositionItem || isEncargoGroup) {
              const prefixMatch = stageLabel.match(/^([0-9]+(?:\.[0-9]+)*)/);
              const isRootEtapa = !prefixMatch || !prefixMatch[1].includes('.');
              // Hachura visual da linha inteira, sem desenho manual: o
              // autoTable mantém este fundo também nas quebras de página.
              data.cell.styles.fillColor = isTotais
                ? [220, 230, 241]
                : isCompositionItem || isRootEtapa ? [214, 224, 236] : [239, 243, 247];
              if (s.key === 'cronograma' && isEtapa && !isCronogramaTotal) {
                data.cell.styles.fillColor = [255, 255, 255];
              }
              data.cell.styles.fontStyle = 'bold';
              data.cell.styles.textColor = [31, 56, 100];
              if (isCronogramaTotal) {
                data.cell.styles.fillColor = [220, 230, 241];
                data.cell.styles.font = 'helvetica';
                data.cell.styles.fontSize = 8;
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.textColor = [31, 56, 100];
                data.cell.styles.halign = data.column.index === 1 ? 'left' : 'center';
              }
            }

            if (s.key === 'bdi' && data.column.index === 0 && firstCol && !secondCol) data.cell.colSpan = 2;
            if (isBdiColumnHeader) {
              data.cell.styles.fillColor = [31, 56, 100];
              data.cell.styles.textColor = [255, 255, 255];
              data.cell.styles.fontStyle = 'bold';
              data.cell.styles.halign = data.column.index === 1 ? 'right' : 'left';
            }

            if (isSubitemMemoria) {
              data.cell.styles.fontStyle = 'italic';
              data.cell.styles.textColor = [50, 50, 50];
              if (data.column.index === 1) {
                data.cell.styles.cellPadding = { left: 8, top: 1, bottom: 1, right: 1 };
              }
            } 
            else if (s.key !== 'bdi' && firstCol !== '' && secondCol !== '') {
              data.cell.styles.fontStyle = 'bold';
            }
            if (abcGroup) {
              const abcStyle = ABC_GROUP_STYLES[abcGroup];
              data.cell.styles.fillColor = hexToRgb(abcStyle.fill);
              data.cell.styles.textColor = hexToRgb(abcStyle.text);
              data.cell.styles.fontStyle = 'bold';
              if (data.column.index === 1) data.cell.styles.halign = 'center';
            }
          }
        }
      });
    });
      doc.save(`${orc.nome || "orcamento"}.pdf`);
    } catch (error) {
      console.error("Erro ao exportar relatório PDF", error);
      toast.error(error instanceof Error ? `Não foi possível exportar o PDF: ${error.message}` : "Não foi possível exportar o PDF.");
    }
  };

  /** Transferegov: modalidade PLE (Por Eventos) ou BM (Boletim de Medição). */
  const [tgOpen, setTgOpen] = useState(false);
  const [tgModo, setTgModo] = useState<"" | "PLE" | "BM">("");
  const [tgFrente, setTgFrente] = useState("");
  const [tgErros, setTgErros] = useState<string[] | null>(null);
  const [tgValidado, setTgValidado] = useState(false);
  const [crono, setCrono] = useState<Record<string, Record<number, number>>>({});
  const [cronoMeses, setCronoMeses] = useState(6);
  useEffect(() => {
    (async () => {
      const { data } = await supabase.from("orcamento_cronograma").select("*").eq("orcamento_id", orcId);
      const g: Record<string, Record<number, number>> = {};
      (data ?? []).forEach((r: any) => { (g[r.etapa] ??= {})[r.mes] = Number(r.percentual); });
      setCrono(g);
      const maxSavedMonth = (data ?? []).reduce((max: number, r: any) => Math.max(max, Number(r.mes) || 0), 0);
      const storedMonths = Number(orc.cronograma_meses);
      setCronoMeses(Math.min(36, Math.max(1, maxSavedMonth, Number.isFinite(storedMonths) && storedMonths > 0 ? Math.trunc(storedMonths) : 6)));
    })();
  }, [orc.cronograma_meses, orcId, tgOpen]);

  const buildTransferegov = (modo: "PLE" | "BM") => {
    const erros: string[] = [];
    const bdi = Number(orc.bdi_pct);
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const frente = tgFrente.trim() || "FRENTE 1";
    if (!orc.nome) erros.push("Dados Gerais: informe o nome do orçamento.");
    if (!orc.uf) erros.push("Dados Gerais: informe a UF do empreendimento.");
    if (!priceUfOf(orc) || priceUfOf(orc) === "BR") erros.push("Dados Gerais: informe a UF da base de preços.");
    if (!orc.ref_precos) erros.push("Dados Gerais: informe a base/referência de preços.");
    if (!(bdi >= 0) || orc.bdi_pct == null) erros.push("BDI: percentual não informado.");
    const info = etapasExistentes
      .map(e => ({ label: e, pfx: prefixOf(e), desc: e.replace(/^\s*[0-9]+(?:\.[0-9]+)*\s*[-–.:]?\s*/, "").trim() || e }))
      .filter(x => x.pfx);
    const byPfx = new Map(info.map(x => [x.pfx, x.desc]));
    const ancestors = (pfx: string) => {
      const parts = pfx.split(".");
      return parts.map((_, i) => parts.slice(0, i + 1).join(".")).filter(p => byPfx.has(p));
    };
    const tops = info.filter(x => !x.pfx.includes(".")).sort((a, b) => cmpCode(a.pfx, b.pfx));
    const macroservicos: any[] = [];
    Object.entries(groups)
      .filter(([, g]) => g.list.length > 0)
      .sort(([, a], [, b]) => cmpCode(prefixOf(a.label), prefixOf(b.label)))
      .forEach(([, g]) => {
        const pfx = prefixOf(g.label);
        if (!pfx) erros.push(`Itens sem etapa (${g.list.length}): todo item precisa estar dentro de uma etapa.`);
        const chain = pfx ? ancestors(pfx) : [];
        const top = chain[0];
        const evNum = top ? tops.findIndex(t => t.pfx === top) + 1 : 1;
        const evTitulo = top ? byPfx.get(top)! : "SEM ETAPA";
        const descricao = (chain.length ? chain.map(p => byPfx.get(p)).join(" / ") : g.label).slice(0, 100);
        const servicos = g.list.map((i, idx) => {
          const ref = `Item ${i.item || "?"} (${(i.descricao || "").slice(0, 40)})`;
          if (!i.codigo) erros.push(`${ref}: código não informado.`);
          if (!i.fonte) erros.push(`${ref}: fonte não informada.`);
          if (!i.unidade) erros.push(`${ref}: unidade não informada.`);
          if (!(Number(i.quantidade) > 0)) erros.push(`${ref}: quantidade deve ser maior que zero.`);
          if (!(Number(i.preco_unitario) > 0)) erros.push(`${ref}: preço unitário zerado.`);
          const cu = r2(Number(i.preco_unitario));
          const pu = r2(cu * (1 + bdi));
          const q = Number(i.quantidade);
          const cod = String(i.codigo ?? "").trim();
          const base: any = {
            numeroServico: idx + 1,
            fonte: (i.fonte || "OUTROS").toUpperCase(),
            codigo: /^\d+$/.test(cod) ? Number(cod) : cod,
            descricao: i.descricao,
            unidade: (i.unidade || "").toUpperCase(),
            custoUnitarioReferencia: cu,
            custoUnitario: cu,
            // O JSON PLE usa fator decimal (0,24), não percentual (24).
            // O formato de referência do BM usa percentual (25.0), enquanto
            // o PLE usa fator decimal (0.24). A adaptação é específica do modo.
            bdi: modo === "BM" ? r2(bdi * 100) : r2(bdi),
            precoUnitario: pu,
            precoTotal: r2(pu * q),
            quantidadeTotal: q,
            observacao: "",
          };
          const allocations = pleAllocations.filter(a => a.item_id === i.id);
          const rawFronts = allocations.map(a => {
            const front = pleFronts.find(f => f.id === a.frente_id);
            return { numero: front?.numero ?? 0, nomeFrenteObra: front?.nome ?? "", quantidadeItens: Number(a.quantidade), ...(a.mes_conclusao ? { numeroMesConclusao: a.mes_conclusao } : {}) };
          });
          const sharedFronts = allocations.length && modo === "BM"
            ? Array.from(rawFronts.reduce((map, front) => {
                const key = `${front.numero}|${front.nomeFrenteObra}`;
                const previous = map.get(key);
                map.set(key, { ...front, quantidadeItens: (previous?.quantidadeItens ?? 0) + front.quantidadeItens });
                return map;
              }, new Map<string, (typeof rawFronts)[number]>()).values())
            : allocations.length
            ? rawFronts
            : [{ numero: pleFronts[0]?.numero ?? 1, nomeFrenteObra: pleFronts[0]?.nome ?? frente, quantidadeItens: q }];
          if (modo === "PLE") {
            const persistedEvent = pleEvents.find(e => e.id === i.evento_id);
            const eventNumber = persistedEvent?.numero ?? evNum;
            const eventTitle = persistedEvent?.titulo ?? evTitulo;
            if (!persistedEvent) erros.push(`${ref}: associe o item a um evento PLE na aba Eventos e Frentes.`);
            base.evento = { numeroEvento: eventNumber, titulo: eventTitle };
            if (allocations.length) {
              base.frentesDeObra = sharedFronts.map(f => ({ ...f, numeroMesConclusao: f.numeroMesConclusao ?? 1 }));
              const distributed = allocations.reduce((sum, a) => sum + Number(a.quantidade || 0), 0);
              if (Math.abs(distributed - q) > 0.0001) erros.push(`${ref}: a soma das frentes (${distributed}) não corresponde à quantidade total (${q}).`);
            } else {
              erros.push(`${ref}: distribua a quantidade entre as frentes de obra.`);
              base.frentesDeObra = [{ numero: 1, nomeFrenteObra: frente, quantidadeItens: q, numeroMesConclusao: 1 }];
            }
          } else {
            base.frentesDeObra = sharedFronts;
          }
          return base;
        });
        const ms: any = { numeroMacroservico: macroservicos.length + 1, descricao, servicos };
        if (modo === "BM") {
          const row = crono[g.label] ?? {};
          const parcelas = Object.entries(row)
            .map(([m, v]) => ({ numeroParcela: Number(m), percentualParcela: r2(Number(v) * 100) }))
            .filter(p => p.percentualParcela > 0)
            .sort((a, b) => a.numeroParcela - b.numeroParcela);
          const soma = r2(parcelas.reduce((s, p) => s + p.percentualParcela, 0));
          if (!parcelas.length) erros.push(`Cronograma: etapa "${g.label}" sem percentuais mensais.`);
          else if (Math.abs(soma - 100) > 0.01) erros.push(`Cronograma: etapa "${g.label}" soma ${soma.toLocaleString("pt-BR")}% (deve ser 100%).`);
          ms.parcelas = parcelas;
        }
        macroservicos.push(ms);
      });
    if (!macroservicos.length) erros.push("Planilha Orçamentária sem itens.");
    return { erros: Array.from(new Set(erros)), data: { macroservicos } };
  };

  const exportTransferegov = () => {
    if (!tgModo) return toast.error("Escolha a modalidade de acompanhamento");
    const { erros, data } = buildTransferegov(tgModo);
    if (erros.length) { setTgErros(erros); setTgValidado(false); return; }
    setTgErros(null); setTgValidado(true);
    const blob = new Blob([JSON.stringify(data, null, 4)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${orc.nome || "orcamento"}-transferegov-${tgModo}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setTgOpen(false);
    toast.success(`JSON ${tgModo} gerado`);
  };

  const [tgProp, setTgProp] = useState({ nrproposta: "", anoproposta: String(new Date().getFullYear()), nrmeta: "", nrsubmeta: "" });
  const [tgInfo, setTgInfo] = useState<any>(null);
  const [tgBusy, setTgBusy] = useState(false);
  const consultarFn = useServerFn(consultarPropostaTG);
  const enviarFn = useServerFn(enviarPOTransferegov);
    const consultarProposta = async () => {
    if (!tgProp.nrproposta || !tgProp.anoproposta) return toast.error("Informe número e ano da proposta");
    setTgBusy(true); setTgInfo(null);
    try {
      const r = await consultarFn({ data: { nrproposta: tgProp.nrproposta, anoproposta: tgProp.anoproposta } });
      if (!r.ok) { setTgInfo({ error: `Proposta não encontrada ou sem dados (${r.status}): ${r.mensagem}` }); return; }
      setTgInfo(r);
    } catch (e: any) { toast.error(e?.message ?? "Erro ao consultar"); }
    finally { setTgBusy(false); }
  };
  const enviarTransferegov = async () => {
    if (!tgModo) return toast.error("Escolha a modalidade de acompanhamento");
    if (Object.values(tgProp).some(v => !v)) return toast.error("Preencha proposta, ano, meta e submeta");
    const { erros, data } = buildTransferegov(tgModo);
    if (erros.length) { setTgErros(erros); setTgValidado(false); return; }
    if (!window.confirm(`Enviar a planilha para a proposta ${tgProp.nrproposta}/${tgProp.anoproposta}, meta ${tgProp.nrmeta}, submeta ${tgProp.nrsubmeta}?`)) return;
    setTgBusy(true);
    try {
      const r = await enviarFn({ data: { ...tgProp, orcamentoId: orc.id, payload: data as any } });
      if (r.ok) { toast.success("Planilha enviada ao Transferegov"); setTgOpen(false); }
      else setTgErros([`Transferegov recusou o envio (${r.status}): ${r.mensagem}`]);
    } catch (e: any) { toast.error(e?.message ?? "Erro ao enviar"); }
    finally { setTgBusy(false); }
  };
  const validarTransferegov = () => {
    if (!tgModo) return toast.error("Escolha a modalidade de acompanhamento");
    const { erros } = buildTransferegov(tgModo);
    setTgErros(erros.length ? erros : null);
    setTgValidado(!erros.length);
    if (!erros.length) toast.success("Estrutura válida para geração do arquivo");
  };

  return (
    <div className="mt-4 max-w-2xl space-y-4">
      {transferegovOnly && <Button variant="outline" onClick={()=>{ setTgErros(null); setTgValidado(false); setTgOpen(true); }}><FileDown className="mr-2 size-4"/>Configurar envio ao Transferegov</Button>}
      <div className={transferegovOnly ? "hidden" : "space-y-4"}>
      <p className="text-sm text-muted-foreground">Selecione as abas que devem compor o relatório. As composições analíticas são carregadas somente quando selecionadas.</p>
      <div className="flex gap-2 text-xs">
        <button className="underline text-muted-foreground" onClick={()=>all(true)}>Selecionar todas</button>
        <button className="underline text-muted-foreground" onClick={()=>all(false)}>Limpar</button>
      </div>
      <div className="rounded-lg border bg-card divide-y">
        {RELATORIO_TABS.map(t => (
          <label key={t.key} className="flex items-center gap-3 p-3 cursor-pointer hover:bg-muted/40">
            <Checkbox checked={!!sel[t.key]} onCheckedChange={()=>toggle(t.key)} />
            <span className="text-sm">{t.label}</span>
          </label>
        ))}
      </div>
      <label className="flex items-center gap-3 rounded-lg border p-3 cursor-pointer">
        <Checkbox checked={somenteProprias} onCheckedChange={(v) => setSomenteProprias(!!v)} />
        <span className="text-sm">No relatório de composições, mostrar somente a fonte PRÓPRIA</span>
      </label>
      {sel.bdi && bdiIncomplete && <p className="rounded border border-amber-500/50 bg-amber-50 p-3 text-sm text-amber-950" role="alert">O relatório BDI exige CF, PIS, COFINS, INSS, tributos estaduais e ISS informados e salvos na aba BDI. Digite 0 quando não houver incidência, ou desmarque BDI para exportar as demais seções.</p>}
      {sel.composicao && <p className="text-xs text-muted-foreground">Cada composição é apresentada uma vez por fonte, código, data-base e regime. Os subtotais da CPU são por unidade e não são multiplicados pelas quantidades dos itens do orçamento.</p>}
      {sel.composicao && analiticasLoading && <p className="text-sm text-muted-foreground" role="status">Carregando composições analíticas; a exportação será habilitada ao concluir.</p>}
      {sel.composicao && analiticasError && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" role="alert">
          <span>Não foi possível carregar as composições: {analiticasError}</span>
          <Button size="sm" variant="outline" onClick={() => setAnaliticasRetry(value => value + 1)}>Tentar novamente</Button>
        </div>
      )}
      {sel.composicao && analiticasConflicts.length > 0 && (
        <div className="rounded-lg border border-amber-500/50 bg-amber-50 p-3 text-sm text-amber-950" role="alert">
          <p className="font-semibold">Atenção: há composições repetidas com preços unitários diferentes.</p>
          <p className="mt-1">Cada composição será apresentada uma vez. Confira os valores importados antes de usar o relatório:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {analiticasConflicts.map((conflict, index) => (
              <li key={`${conflict.fonte}-${conflict.codigo}-${index}`}>
                {conflict.fonte} · {conflict.codigo} (itens {conflict.items.join(", ")}): {conflict.prices.map((price: number) => fmtBRL(price)).join(" / ")}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex gap-3 flex-wrap">
        <Button onClick={exportXlsx} disabled={(sel.composicao && (analiticasLoading || !!analiticasError)) || (sel.bdi && bdiIncomplete)}><FileDown className="mr-2 size-4"/>Exportar .xlsx</Button>
        <Button
          variant="outline"
          className="transition-colors hover:border-primary hover:bg-primary hover:text-primary-foreground"
          onClick={exportPdf}
          disabled={(sel.composicao && (analiticasLoading || !!analiticasError)) || (sel.bdi && bdiIncomplete)}
        >
          <FileDown className="mr-2 size-4"/>Exportar .pdf
        </Button>
      </div>
      </div>
      <Dialog open={tgOpen} onOpenChange={setTgOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Gerar JSON para o Transferegov</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1">
              <Label>Modalidade de acompanhamento</Label>
              <Select value={tgModo} onValueChange={(v)=>{ setTgModo(v as any); setTgErros(null); setTgValidado(false); }}>
                <SelectTrigger><SelectValue placeholder="Selecione..." /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="PLE">PLE – Por Eventos</SelectItem>
                  <SelectItem value="BM">BM – Boletim de Medição</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {tgModo === "BM" ? "Usa as frentes cadastradas e o Cronograma F/F; cada etapa com itens precisa ter parcelas mensais somando 100%."
                  : tgModo === "PLE" ? "Usa os eventos, as frentes e a distribuição de quantidades cadastrados no orçamento."
                  : "Escolha a modalidade antes de gerar o arquivo."}
              </p>
            </div>
            {tgModo && <div className="rounded-md border bg-muted/20 p-3 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">Estrutura compartilhada</p>
                  <p className="text-xs text-muted-foreground">As mesmas frentes podem ser usadas nos arquivos PLE e BM.</p>
                </div>
                {tgValidado && <span className="text-xs font-medium text-emerald-700">Estrutura válida</span>}
              </div>
              <div className="grid gap-2 sm:grid-cols-3 text-sm">
                <div className="rounded border bg-background px-3 py-2"><span className="text-muted-foreground">Eventos</span><br /><b>{pleEvents.length}</b>{tgModo === "PLE" && <span className="text-muted-foreground"> cadastrados</span>}</div>
                <div className="rounded border bg-background px-3 py-2"><span className="text-muted-foreground">Frentes de obra</span><br /><b>{pleFronts.length}</b></div>
                <div className="rounded border bg-background px-3 py-2"><span className="text-muted-foreground">Distribuições</span><br /><b>{pleAllocations.length}</b></div>
              </div>
              <div className="space-y-1">
                <Label>Frentes cadastradas utilizadas no arquivo</Label>
                {pleFronts.length ? <div className="flex flex-wrap gap-2">{pleFronts.map((f: any) => <span key={f.id} className="rounded-full border bg-background px-2.5 py-1 text-xs">{f.numero}. {f.nome}</span>)}</div> : <p className="text-xs text-muted-foreground">Nenhuma frente cadastrada. O arquivo usará a frente padrão abaixo.</p>}
              </div>
              <div className="space-y-1">
                <Label>Nome da frente padrão</Label>
                <Input value={tgFrente} placeholder={pleFronts[0]?.nome || "FRENTE 1"} onChange={e=>{ setTgFrente(e.target.value); setTgValidado(false); }} />
                <p className="text-xs text-muted-foreground">Aplicada somente aos itens do orçamento que não tiverem frente ou distribuição definida. Se todos os itens estiverem associados, este campo não será utilizado.</p>
              </div>
            </div>}
            {tgModo === "BM" && <div className="rounded-md border p-3 text-sm">
              <p className="font-medium">Cronograma físico-financeiro</p>
              <p className="text-xs text-muted-foreground">{cronoMeses} meses configurados. As parcelas de cada macroserviço serão extraídas do Cronograma F/F e validadas para totalizar 100%.</p>
            </div>}
            <div className="rounded-md border p-3 space-y-2">
              <p className="text-sm font-medium">Envio direto ao Transferegov</p>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1"><Label>Nº da proposta</Label><Input value={tgProp.nrproposta} onChange={e=>setTgProp({...tgProp,nrproposta:e.target.value.replace(/\D/g,"")})} /></div>
                <div className="space-y-1"><Label>Ano</Label><Input value={tgProp.anoproposta} placeholder="2026" onChange={e=>setTgProp({...tgProp,anoproposta:e.target.value.replace(/\D/g,"")})} /></div>
                <div className="space-y-1"><Label>Nº da meta</Label><Input value={tgProp.nrmeta} onChange={e=>setTgProp({...tgProp,nrmeta:e.target.value.replace(/\D/g,"")})} /></div>
                <div className="space-y-1"><Label>Nº da submeta</Label><Input value={tgProp.nrsubmeta} onChange={e=>setTgProp({...tgProp,nrsubmeta:e.target.value.replace(/\D/g,"")})} /></div>
              </div>
              <Button size="sm" variant="outline" onClick={consultarProposta} disabled={tgBusy}>Consultar proposta</Button>
                            {tgInfo && (
                <div className="mt-4 p-4 bg-green-50/50 border border-green-100 rounded-lg text-sm max-h-80 overflow-y-auto">
                  {tgInfo.error ? (
                    <div className="text-red-600">{tgInfo.error}</div>
                  ) : (
                    <div className="space-y-4">
                      <div className="font-semibold text-green-800">Proposta Encontrada</div>
                      <div className="space-y-1 text-green-900/80">
                        <p><span className="font-medium">Sistema:</span> {tgInfo.sistema}</p>
                        <p><span className="font-medium">Proposta:</span> {tgInfo.proposta}</p>
                      </div>
                      <div className="pt-2 border-t border-green-200/50">
                        <div className="font-medium text-green-800 mb-2">Metas:</div>
                        {tgInfo.metas?.length === 0 ? <p className="text-muted-foreground text-xs">Sem metas cadastradas.</p> : tgInfo.metas?.map((m: any, i: number) => (
                          <div key={i} className="mb-4">
                            <ul className="list-disc pl-4 space-y-2 text-green-900/90">
                              <li>
                                <span className="font-medium">Descrição:</span> {m.descricao}
                                {m.submetas?.map((s: any, j: number) => (
                                  <ul key={j} className="list-circle pl-6 mt-2 space-y-1 text-xs">
                                    <li><span className="font-medium">Submeta:</span> {s.descricao}
                                      <ul className="list-square pl-6 mt-1 space-y-1 text-green-800/80">
                                        <li><span className="font-medium">Regime de Execução de Obras:</span> {s.regimeExecucao || "-"}</li>
                                        <li><span className="font-medium">Número do Lote:</span> {s.numeroLote || "-"}</li>
                                        <li><span className="font-medium">Valor Contrapartida:</span> R$ {s.valorContrapartida}</li>
                                        <li><span className="font-medium">Valor Repasse:</span> R$ {s.valorRepasse}</li>
                                        <li><span className="font-medium">Previsão de Início da Obra:</span> {s.previsaoInicioObra || "-"}</li>
                                        <li><span className="font-medium">Acompanhado por eventos:</span> {s.acompanhamentoPorEventos}</li>
                                        <li><span className="font-medium">Duração da Obra:</span> {s.duracaoObraMeses ? `${s.duracaoObraMeses} meses` : "-"}</li>
                                        <li><span className="font-medium">Data Base:</span> {s.dataBase || "-"}</li>
                                        <li><span className="font-medium">Localidade:</span> {s.ufLocalidade || "-"}</li>
                                        <li><span className="font-medium">Obra Desonerada:</span> {s.obraDesonerada}</li>
                                        <li><span className="font-medium">Submeta via API:</span> {s.submetaViaApi}</li>
                                      </ul>
                                    </li>
                                  </ul>
                                ))}
                              </li>
                            </ul>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
            {tgErros && (
              <div className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm max-h-60 overflow-auto">
                <p className="font-medium text-destructive mb-1">Corrija antes de gerar ({tgErros.length}):</p>
                <ul className="list-disc pl-5 space-y-0.5">{tgErros.map((e,i)=><li key={i}>{e}</li>)}</ul>
              </div>
            )}
          </div>
          <DialogFooter className="flex-wrap sm:justify-between">
            <Button variant="ghost" onClick={()=>setTgOpen(false)}>Cancelar</Button>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={validarTransferegov} disabled={!tgModo || tgBusy}>Validar estrutura</Button>
              <Button variant="outline" onClick={exportTransferegov} disabled={!tgModo || tgBusy}>Baixar JSON</Button>
              <Button onClick={enviarTransferegov} disabled={!tgModo || tgBusy}>{tgBusy ? "Enviando..." : "Enviar ao Transferegov"}</Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}



function LicitacaoTab({ orc, orcId, items, bdis: parentBdis = [], subtotal, totalComBdi }: any) {
  const bdi = Number(orc.bdi_pct) || 0;
  const [bdis, setBdis] = useState<BdiProfile[]>([]);
  const [valorFinal, setValorFinal] = useState("");
  const [modo, setModo] = useState<"linear" | "linear_2_casas" | "individual">("linear");
  const [discounts, setDiscounts] = useState<Record<string, number>>({});
  const [aplicarSolver, setAplicarSolver] = useState(false);
  const [relatoriosOpen, setRelatoriosOpen] = useState(false);
  const [salvo, setSalvo] = useState(false);
  const [carregando, setCarregando] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      const { data } = await (supabase as any).from("orcamento_licitacoes").select("valor_final,modo").eq("orcamento_id", orcId).maybeSingle();
      if (active && data) { setValorFinal(String(data.valor_final)); setModo(["linear_2_casas", "individual"].includes(data.modo) ? data.modo : "linear"); setSalvo(true); }
      if (active) setDiscounts(Object.fromEntries((items as Item[]).map(item => [item.id, Number(item.desconto_licitacao ?? 0)])));
      const { data: bdiRows } = await (supabase as any).from("orcamento_bdis").select("id,bdi_pct").eq("orcamento_id", orcId);
      if (active) setBdis((bdiRows ?? []) as BdiProfile[]);
      if (active) setCarregando(false);
    })();
    return () => { active = false; };
  }, [items, orcId]);

  const alvo = Number(valorFinal.includes(",") ? valorFinal.replace(/\./g, "").replace(",", ".") : valorFinal);
  const fator = totalComBdi > 0 && alvo > 0 ? alvo / totalComBdi : 0;
  const desconto = fator > 0 ? (1 - fator) * 100 : 0;
  const calculado = useMemo(() => {
    if ((modo !== "individual" && !(alvo > 0)) || !(totalComBdi > 0)) return { rows: [], total: 0, diferenca: 0, ajustado: 0 };
    const rows = (items as Item[]).map((item, index) => {
      const original = Number(item.preco_unitario) || 0;
      const linear = modo === "individual" ? discountedPrice(original, discounts[item.id] ?? 0) : original * fator;
      const itemBdi = Number(bdis.find((profile) => profile.id === item.bdi_id)?.bdi_pct ?? bdi);
      return { item, index, linear, bdi: itemBdi, ajusteFinal: false, preco: modo === "linear_2_casas" ? Math.round(linear * 100) / 100 : linear };
    });
    if (modo === "linear_2_casas" && aplicarSolver && rows.length) {
      // Solver em centavos: combina alterações de R$ 0,01 em vários itens,
      // mantendo todos os preços unitários com exatamente duas casas.
      const candidatos = rows.filter(r => Number(r.item.quantidade) > 0).sort((a, b) => Number(b.item.quantidade) - Number(a.item.quantidade));
      const alvoCentavos = Math.round(alvo * 100);
      const totalCentavos = () => Math.round(rows.reduce((s, r) => s + Number(r.item.quantidade) * r.preco * (1 + r.bdi), 0) * 100);
      let atualCentavos = totalCentavos();
      for (let iter = 0; iter < 10000 && atualCentavos !== alvoCentavos && candidatos.length; iter++) {
        const direcao = atualCentavos < alvoCentavos ? 1 : -1;
        let melhor = { row: candidatos[0], valor: candidatos[0].preco, distancia: Math.abs(alvoCentavos - atualCentavos) };
        for (const row of candidatos) {
          const anterior = row.preco;
          const proximo = Math.max(0, Math.round((anterior + direcao * 0.01) * 100) / 100);
          if (proximo === anterior) continue;
          row.preco = proximo;
          const novoTotal = totalCentavos();
          row.preco = anterior;
          const distancia = Math.abs(alvoCentavos - novoTotal);
          if (distancia < melhor.distancia) melhor = { row, valor: proximo, distancia };
        }
        if (melhor.distancia >= Math.abs(alvoCentavos - atualCentavos)) break;
        melhor.row.preco = melhor.valor;
        atualCentavos = totalCentavos();
      }
      // Algumas quantidades tornam impossível atingir determinado centavo
      // alterando apenas R$ 0,01 no preço unitário. Nesse caso, aplica-se o
      // saldo restante no item de maior impacto, com precisão de até 6 casas,
      // para que o total monetário final coincida exatamente com a proposta.
      for (let ajuste = 0; ajuste < 3 && atualCentavos !== alvoCentavos; ajuste++) {
        const row = candidatos[0];
        const impacto = Number(row.item.quantidade) * (1 + row.bdi);
        if (!(impacto > 0)) break;
        const saldo = (alvoCentavos - atualCentavos) / 100;
        row.preco = Math.max(0, Math.round((row.preco + saldo / impacto) * 1e6) / 1e6);
        row.ajusteFinal = true;
        atualCentavos = totalCentavos();
      }
    }
    const total = rows.reduce((s, r) => s + Number(r.item.quantidade) * r.preco * (1 + r.bdi), 0);
    const totalArredondado = Math.round(total * 100) / 100;
    return { rows, total: totalArredondado, diferenca: alvo - totalArredondado };
  }, [alvo, aplicarSolver, bdi, bdis, discounts, fator, items, modo, totalComBdi]);
  const awardedTotal = modo === "individual" ? calculado.total : alvo;
  const effectiveDiscount = totalComBdi > 0 && awardedTotal > 0 ? 1 - awardedTotal / totalComBdi : 0;

  const save = async () => {
    const finalValue = modo === "individual" ? calculado.total : alvo;
    if (!(finalValue > 0)) return toast.error("Informe um valor final de licitação maior que zero");
    if (modo === "individual") {
      for (const item of items as Item[]) {
        const update = await supabase.from("orcamento_itens").update({ desconto_licitacao: discounts[item.id] ?? 0 }).eq("id", item.id);
        if (update.error) return toast.error(update.error.message);
      }
    }
    const { error } = await (supabase as any).from("orcamento_licitacoes").upsert({ orcamento_id: orcId, valor_final: finalValue, modo, precos_itens: Object.fromEntries(calculado.rows.map(row => [row.item.id, row.preco])), updated_at: new Date().toISOString() }, { onConflict: "orcamento_id" });
    if (error) return toast.error(error.message);
    setSalvo(true); toast.success("Configuração de licitação salva");
  };
  const exportXlsx = async () => {
    if (!calculado.rows.length) return toast.error("Informe o valor final antes de exportar");
    const XLSX = await import("xlsx-js-style");
    const rows = [["Etapa", "Item", "Fonte", "Código", "Descrição", "Un.", "Quantidade", "Preço unitário original", "Desconto do item", "Preço unitário licitado sem BDI", "Preço unitário licitado com BDI", "Total licitado"], ...calculado.rows.map(r => [r.item.etapa || "", r.item.item || "", r.item.fonte || "", r.item.codigo || "", r.item.descricao, r.item.unidade || "", Number(r.item.quantidade), Number(r.item.preco_unitario), Number(r.item.preco_unitario) > 0 ? 1 - r.preco / Number(r.item.preco_unitario) : 0, r.preco, r.preco * (1 + r.bdi), Number(r.item.quantidade) * r.preco * (1 + r.bdi)]), ["", "", "", "", "", "", "", "", "", "", "TOTAL", calculado.total]];
    const ws = XLSX.utils.aoa_to_sheet([["PLANILHA ORÇAMENTÁRIA AJUSTADA — LICITAÇÃO"], ["Valor original c/ BDI", totalComBdi], ["Valor vencedor c/ BDI", awardedTotal], ["Desconto", effectiveDiscount], [], ...rows]);
    ws["A1"].s = { font: { bold: true, color: { rgb: "FFFFFF" } }, fill: { fgColor: { rgb: "1F3864" } } };
    ws["A4"].z = "0.00%";
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Licitação");
    XLSX.writeFile(wb, `${orc.nome || "orcamento"}-licitacao.xlsx`);
  };
  const itemsAjustados = calculado.rows.map(r => {
    const precoOriginal = Number(r.item.preco_unitario) || 0;
    return {
      ...r.item,
      preco_unitario_original: precoOriginal,
      fator_preco_licitado: precoOriginal > 0 ? r.preco / precoOriginal : fator,
      preco_unitario: r.preco,
    };
  });
  const subtotalLicitado = calculado.rows.reduce((s, r) => s + Number(r.item.quantidade) * r.preco, 0);
  const totalEncargosLicitado = subtotalLicitado * Number(orc.encargos_pct || 0);

  return <div className="mt-4 max-w-6xl space-y-5">
    <div><h2 className="text-lg font-semibold">Licitação</h2><p className="text-sm text-muted-foreground">Informe o valor final da proposta vencedora para recalcular os preços unitários e os relatórios do orçamento.</p></div>
    <div className="grid gap-4 md:grid-cols-3">
      <Field label="Valor final da planilha vencedora (R$)"><Input value={modo === "individual" ? String(calculado.total) : valorFinal} disabled={modo === "individual"} onChange={e => { setValorFinal(e.target.value); setSalvo(false); }} placeholder="0,00" /></Field>
      <Field label="Forma de aplicação do desconto"><Select value={modo} onValueChange={v => { setModo(v as any); setSalvo(false); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="linear">Desconto linear</SelectItem><SelectItem value="linear_2_casas">Desconto linear com ajuste para 2 casas decimais</SelectItem><SelectItem value="individual">Desconto individual</SelectItem></SelectContent></Select></Field>
      <div className="rounded-lg border bg-muted/20 p-3"><p className="text-xs text-muted-foreground">Desconto calculado</p><p className="text-2xl font-semibold">{fmtPct(effectiveDiscount)}</p><p className="text-xs text-muted-foreground">Original: {fmtBRL(totalComBdi)} · Vencedora: {fmtBRL(awardedTotal || 0)}</p></div>
    </div>
    {modo === "individual" && <div className="overflow-x-auto border rounded"><table className="w-full text-sm"><thead className="bg-muted"><tr><th className="p-2 text-left">Item</th><th className="p-2 text-left">Descrição</th><th className="p-2 text-left">Redução (%)</th></tr></thead><tbody>{(items as Item[]).map(item => <tr key={item.id} className="border-t"><td className="p-2">{item.item}</td><td className="p-2">{item.descricao}</td><td className="p-2"><Input aria-label={`Desconto ${item.item ?? item.id}`} type="number" min={0} max={100} step="any" value={discounts[item.id] ?? 0} onChange={event => { setDiscounts({ ...discounts, [item.id]: Math.max(0, Math.min(100, Number(event.target.value) || 0)) }); setSalvo(false); }} className="w-28" /></td></tr>)}</tbody></table></div>}
    {modo === "linear_2_casas" && <label className="flex items-start gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 cursor-pointer"><Checkbox checked={aplicarSolver} onCheckedChange={v => setAplicarSolver(!!v)} /><span><b>Aplicar solver para eliminar o resíduo?</b><br />Antes do solver, o desconto exibido é o mesmo percentual global em todos os itens. Ao ativar, o sistema combina alterações de centavos e, se necessário, aplica o saldo final com precisão de até seis casas no item de maior impacto, para fazer o total monetário coincidir com a proposta vencedora. Resíduo atual: <b>{fmtBRL(calculado.diferenca)}</b>.</span></label>}
    <div className="flex flex-wrap gap-2"><Button onClick={save} disabled={carregando}><Save className="mr-2 size-4" />{salvo ? "Configuração salva" : "Salvar licitação"}</Button><Button variant="outline" onClick={() => setRelatoriosOpen(true)} disabled={!calculado.rows.length}><FileDown className="mr-2 size-4" />Relatórios da licitação</Button></div>
    {calculado.rows.length > 0 && <div className="rounded-lg border overflow-auto"><table className="w-full text-sm"><thead><tr className="bg-muted"><th className="p-2 text-left">Item</th><th className="p-2 text-left">Código</th><th className="p-2 text-left">Descrição</th><th className="p-2 text-right">Qtd.</th><th className="p-2 text-right">PU original</th><th className="p-2 text-right">Desconto</th><th className="p-2 text-right">PU licitado</th><th className="p-2 text-right">Total</th></tr></thead><tbody>{calculado.rows.map(r => <tr key={r.item.id} className="border-t"><td className="p-2">{r.item.item || "—"}</td><td className="p-2">{r.item.codigo || "—"}</td><td className="p-2 min-w-80">{r.item.descricao}</td><td className="p-2 text-right">{fmtNum(Number(r.item.quantidade), 4)}</td><td className="p-2 text-right">{fmtBRL(Number(r.item.preco_unitario))}</td><td className="p-2 text-right">{fmtPct(Number(r.item.preco_unitario) > 0 ? 1 - r.preco / Number(r.item.preco_unitario) : 0)}</td><td className="p-2 text-right">{r.preco.toLocaleString("pt-BR", { minimumFractionDigits: r.ajusteFinal ? 6 : 2, maximumFractionDigits: r.ajusteFinal ? 6 : 2 })}{r.ajusteFinal && <span className="ml-1 text-xs text-amber-700">(ajuste)</span>}</td><td className="p-2 text-right">{fmtBRL(Number(r.item.quantidade) * r.preco * (1 + r.bdi))}</td></tr>)}</tbody><tfoot><tr className="border-t bg-muted font-semibold"><td className="p-2" colSpan={7}>TOTAL LICITADO C/ BDI</td><td className="p-2 text-right">{fmtBRL(calculado.total)}</td></tr></tfoot></table></div>}
    <Dialog open={relatoriosOpen} onOpenChange={setRelatoriosOpen}>
      <DialogContent className="max-h-[90vh] max-w-6xl overflow-y-auto">
        <DialogHeader><DialogTitle>Relatórios da licitação</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Os relatórios usam os preços unitários ajustados, preservando o BDI ({fmtPct(bdi)}) e os encargos sociais ({fmtPct(Number(orc.encargos_pct || 0) )}) da planilha original.</p>
          <div className="grid gap-3 sm:grid-cols-4 rounded-lg border bg-muted/20 p-3 text-sm">
            <div><span className="text-muted-foreground">Total original c/ BDI</span><br /><b>{fmtBRL(totalComBdi)}</b></div>
            <div><span className="text-muted-foreground">Valor vencedor c/ BDI</span><br /><b>{fmtBRL(awardedTotal)}</b></div>
            <div><span className="text-muted-foreground">Desconto global</span><br /><b>{fmtPct(effectiveDiscount)}</b></div>
            <div><span className="text-muted-foreground">Total ajustado</span><br /><b>{fmtBRL(calculado.total)}</b></div>
          </div>
          <RelatorioTab orc={orc} orcId={orcId} items={itemsAjustados} bdis={parentBdis.length ? parentBdis : bdis} subtotal={subtotalLicitado} totalEncargos={totalEncargosLicitado} totalComBdi={calculado.total} />
        </div>
        <DialogFooter><Button variant="outline" onClick={exportXlsx}><FileDown className="mr-2 size-4" />Exportar planilha ajustada</Button><Button onClick={() => setRelatoriosOpen(false)}>Fechar</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}

/* ---------- MEMÓRIA DE CÁLCULO ---------- */
function MemoriaTab({ orcId, items, onItemUpdated }: any) {
  const [etapasExtra] = useEtapasExtra(orcId);
  const etapasExistentes = useMemo(() => {
    const set = new Set<string>();
    items.forEach((i: any) => { if (i.etapa) set.add(i.etapa); });
    etapasExtra.forEach((e: string) => set.add(e));
    return Array.from(set);
  }, [items, etapasExtra]);

  const grouped = useMemo(() => {
    const etapasInfo = etapasExistentes.map(e => ({ etapa: e, label: e, pfx: prefixOf(e) }));
    const etapasPfx = etapasInfo.filter(x => x.pfx).sort((a, b) => b.pfx!.length - a.pfx!.length);
    const etapasOrdenadas = [...etapasInfo].sort((a, b) => {
      if (a.pfx && b.pfx) return cmpCode(a.pfx, b.pfx);
      if (a.pfx) return -1;
      if (b.pfx) return 1;
      return a.label.localeCompare(b.label);
    });
    const map: Record<string, { label: string; list: Item[] }> = {};
    etapasOrdenadas.forEach(e => { map[e.etapa] = { label: e.label, list: [] }; });
    items.forEach((i: any) => {
      const code = (i.item || "").trim();
      const match = etapasPfx.find(({ pfx }) => code === pfx || code.startsWith(pfx + "."));
      const k = match ? match.etapa : "Sem etapa";
      (map[k] ??= { label: "Sem etapa", list: [] }).list.push(i);
    });
    return map;
  }, [items, etapasExistentes]);

  return (
    <div className="mt-4 overflow-x-auto rounded-lg border bg-card pb-4">
      
      <table className="w-full text-sm border-collapse">
        <thead className="bg-muted text-muted-foreground border-b">
          <tr>
            <th rowSpan={2} className="p-2 border-r text-left align-middle font-medium w-16">ITEM</th>
            <th rowSpan={2} className="p-2 border-r text-left align-middle font-medium min-w-[200px]">SERVIÇO</th>
            <th rowSpan={2} className="p-2 border-r text-left align-middle font-medium min-w-[150px]">DESCRIÇÃO</th>
            <th rowSpan={2} className="p-2 border-r text-center align-middle font-medium w-20">VEZ</th>
            <th colSpan={6} className="p-1 border-b border-r text-center font-medium">DADOS</th>
            <th colSpan={3} className="p-1 border-b border-r text-center font-medium">RESULTADO</th>
            <th rowSpan={2} className="p-2 border-r text-center align-middle font-medium w-12">UNID</th>
            <th rowSpan={2} className="p-2 text-center align-middle font-medium w-10"></th>
          </tr>
          <tr className="text-xs">
            <th className="p-1 border-r text-center font-medium w-20">X1</th>
            <th className="p-1 border-r text-center font-medium w-20">X2</th>
            <th className="p-1 border-r text-center font-medium w-20">Y1</th>
            <th className="p-1 border-r text-center font-medium w-20">Y2</th>
            <th className="p-1 border-r text-center font-medium w-20">Z1</th>
            <th className="p-1 border-r text-center font-medium w-20">Z2</th>
            <th className="p-1 border-r text-center font-medium w-16">PARCIAL</th>
            <th className="p-1 border-r text-center font-medium w-16">TOTAL</th>
            <th className="p-1 border-r text-center font-medium w-20">GERAL</th>
          </tr>
        </thead>

        <tbody>
          {Object.entries(grouped).filter(([,g]) => g.label !== "Sem etapa" || g.list.length > 0).map(([k, g]) => (
            <React.Fragment key={k}>
              <tr className="bg-muted/50">
                <td colSpan={15} className="p-2 font-semibold text-xs text-muted-foreground uppercase">{g.label}</td>
              </tr>
              {g.list.sort((a,b)=>cmpCode(a.item||'', b.item||'')).map((i: any) => (
                <MemoriaItemRow key={i.id} item={i} onItemUpdated={onItemUpdated} />
              ))}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MemoriaItemRow({ item, onItemUpdated }: { item: Item; onItemUpdated: (itemId: string, patch: Partial<Item>) => void }) {
  const [mems, setMems] = useState<any[]>(item.memoria || []);
  const [saving, setSaving] = useState(false);

  // sync from props
  useEffect(() => { setMems(item.memoria || []); }, [item.memoria]);

  const fDim = (d1: number, d2: number) => {
    if (d1 + d2 === 0) return 1;
    if (d2 !== 0) return (d1 + d2) / 2;
    return d1;
  };

  const memsCalc = mems.map(m => {
    const p = round2(fDim(m.x1, m.x2) * fDim(m.y1, m.y2) * fDim(m.z1, m.z2));
    return { ...m, parcial: p, total: round2(p * Number(m.vez)) };
  });
  
  const geral = memsCalc.length > 0 ? round2(memsCalc.reduce((a, b) => a + b.total, 0)) : round2(Number(item.quantidade));

  const saveToDb = async (newMems: any[]) => {
    setSaving(true);
    const calc = newMems.map(m => {
      const p = round2(fDim(m.x1, m.x2) * fDim(m.y1, m.y2) * fDim(m.z1, m.z2));
      return { ...m, parcial: p, total: round2(p * Number(m.vez)) };
    });
    const newGeral = calc.length > 0 ? round2(calc.reduce((a, b) => a + b.total, 0)) : round2(Number(item.quantidade));
    const { error } = await supabase.from("orcamento_itens").update({ memoria: newMems, quantidade: newGeral }).eq("id", item.id);
    setSaving(false);
    if (error) toast.error("Erro ao salvar memória");
    else onItemUpdated(item.id, { memoria: newMems, quantidade: newGeral });
  };

  const addMem = () => {
    const n = [...mems, { id: Math.random().toString(36).slice(2), descricao: "", vez: 1, x1: 0, x2: 0, y1: 0, y2: 0, z1: 0, z2: 0 }];
    setMems(n);
    saveToDb(n);
  };

  const updateMem = (id: string, field: string, value: any) => {
    const n = mems.map(m => m.id === id ? { ...m, [field]: value } : m);
    setMems(n);
  };
  
  const commitMem = () => {
    saveToDb(mems);
  };

  const removeMem = (id: string) => {
    const n = mems.filter(m => m.id !== id);
    setMems(n);
    saveToDb(n);
  };

  return (
    <>
      <tr className="border-b hover:bg-muted/20">
        <td className="p-2 border-r font-mono text-xs">{item.item}</td>
        <td colSpan={11} className="p-2 border-r text-xs font-medium bg-muted/5">{item.descricao}</td>
        <td className="p-2 border-r text-center font-bold text-blue-600">{geral.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
        <td className="p-2 border-r text-center text-xs">{item.unidade}</td>
        <td className="p-1 text-center">
          <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={addMem} title="Adicionar Memória" disabled={saving}><Plus className="size-4" /></Button>
        </td>
      </tr>
      {memsCalc.map((m) => (
        <tr key={m.id} className="border-b bg-muted/5">
          <td className="border-r"></td>
          <td colSpan={2} className="p-1 border-r pl-6"><Input className="h-7 text-xs rounded-sm border-transparent hover:border-input focus:border-input w-full" style={{ width: "calc(100% - 2rem)" }} value={m.descricao} onChange={e=>updateMem(m.id, 'descricao', e.target.value)} onBlur={commitMem} placeholder="Descrição do subitem..." /></td>
          <td className="p-1 border-r w-20"><Input type="number" className="h-8 w-full text-sm text-center px-1" value={m.vez} onChange={e=>updateMem(m.id, 'vez', Number(e.target.value))} onBlur={commitMem} /></td>
          <td className="p-1 border-r"><Input type="number" className="h-8 text-sm text-center px-1" value={m.x1} onChange={e=>updateMem(m.id, 'x1', Number(e.target.value))} onBlur={commitMem} /></td>
          <td className="p-1 border-r"><Input type="number" className="h-8 text-sm text-center px-1" value={m.x2} onChange={e=>updateMem(m.id, 'x2', Number(e.target.value))} onBlur={commitMem} /></td>
          <td className="p-1 border-r"><Input type="number" className="h-8 text-sm text-center px-1" value={m.y1} onChange={e=>updateMem(m.id, 'y1', Number(e.target.value))} onBlur={commitMem} /></td>
          <td className="p-1 border-r"><Input type="number" className="h-8 text-sm text-center px-1" value={m.y2} onChange={e=>updateMem(m.id, 'y2', Number(e.target.value))} onBlur={commitMem} /></td>
          <td className="p-1 border-r"><Input type="number" className="h-8 text-sm text-center px-1" value={m.z1} onChange={e=>updateMem(m.id, 'z1', Number(e.target.value))} onBlur={commitMem} /></td>
          <td className="p-1 border-r"><Input type="number" className="h-8 text-sm text-center px-1" value={m.z2} onChange={e=>updateMem(m.id, 'z2', Number(e.target.value))} onBlur={commitMem} /></td>
          <td className="p-2 border-r text-center text-xs font-mono">{m.parcial.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td className="p-2 border-r text-center text-xs font-mono font-medium text-blue-600">{m.total.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td colSpan={2} className="border-r"></td>
          <td className="p-1 text-center">
            <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-destructive hover:text-destructive" onClick={()=>removeMem(m.id)}><Trash2 className="size-3" /></Button>
          </td>
        </tr>
      ))}
    </>
  );
}


/* ---------- CURVA ABC ---------- */
type AbcGroup = "A" | "B" | "C";

const abcGroupFor = (index: number, rows: any[]): AbcGroup => {
  const acumuladoAtual = Number(rows[index]?.acumulado ?? 0);
  if (acumuladoAtual <= 80) return "A";
  if (acumuladoAtual <= 95) return "B";
  return "C";
};

const ABC_GROUP_STYLES: Record<AbcGroup, { label: string; description: string; row: string; badge: string; fill: string; text: string }> = {
  A: { label: "A", description: "Prioridade alta · até 80% do acumulado", row: "bg-red-50/50 hover:bg-red-50", badge: "border-red-200 bg-red-50 text-red-700", fill: "FFF4EE", text: "7F1D1D" },
  B: { label: "B", description: "Prioridade média · de 80% a 95%", row: "bg-amber-50/50 hover:bg-amber-50", badge: "border-amber-200 bg-amber-50 text-amber-700", fill: "FFFAE8", text: "854D0E" },
  C: { label: "C", description: "Prioridade baixa · acima de 95%", row: "bg-emerald-50/50 hover:bg-emerald-50", badge: "border-emerald-200 bg-emerald-50 text-emerald-700", fill: "F2FAEE", text: "166534" },
};

const hexToRgb = (hex: string): [number, number, number] => [
  parseInt(hex.slice(0, 2), 16),
  parseInt(hex.slice(2, 4), 16),
  parseInt(hex.slice(4, 6), 16),
];

function CurvaABCTab({ orcId, items, bdiPct, bdis = [] }: any) {
  const { abcItems, totalGeral } = useMemo(() => {
    // 1. Agrupar itens idênticos (mesmo código ou mesma descrição) para não repetir
    const map = new Map<string, any>();
    
    items.filter((i: any) => i.quantidade > 0 && i.preco_unitario > 0).forEach((i: any) => {
      // Usa o código se tiver, senão usa a descrição como chave de agrupamento
      const key = `${(i.codigo || i.descricao).trim().toUpperCase()}|${i.bdi_id || "__default__"}`;
      
      if (map.has(key)) {
        const existing = map.get(key);
        existing.quantidade += Number(i.quantidade);
      } else {
        map.set(key, { ...i, quantidade: Number(i.quantidade) });
      }
    });

    // 2. Calcular totais com BDI
    const list = Array.from(map.values()).map((i: any) => {
      const itemBdiPct = Number(bdis.find((bdi: BdiProfile) => bdi.id === i.bdi_id)?.bdi_pct ?? bdiPct);
      const precoCBdi = i.preco_unitario * (1 + itemBdiPct);
      const total = i.quantidade * precoCBdi;
      return { ...i, precoCBdi, total };
    });

    // 3. Ordenar do maior para o menor custo total
    list.sort((a: any, b: any) => b.total - a.total);

    // 4. Calcular pesos e acumulados
    const totalOrcamento = list.reduce((sum: number, i: any) => sum + i.total, 0);

    let acumulado = 0;
    const abc = list.map((i: any, index: number) => {
      const peso = (i.total / totalOrcamento) * 100;
      acumulado += peso;
      return { ...i, position: index + 1, peso, acumulado };
    });

    return { abcItems: abc, totalGeral: totalOrcamento };
  }, [items, bdiPct, bdis]);

  if (abcItems.length === 0) {
    return <div className="mt-4 p-8 text-center text-muted-foreground border border-dashed rounded-lg">Adicione itens na Planilha Orçamentária para gerar a Curva ABC.</div>;
  }

  // Prepara dados para o gráfico
  // Limitamos aos Top 20 ou até atingir 80% (o que vier primeiro, mas garantindo pelo menos alguns) para o gráfico não ficar ilegível
  // Pega itens da faixa A (até 80%) ou os Top 5, o que for maior, mas limitado a 30 para não estourar a tela
  let chartItems = abcItems.filter((i: any) => i.acumulado <= 80);
  if (chartItems.length === 0 && abcItems.length > 0) chartItems = [abcItems[0]]; // Garante ao menos 1
  if (chartItems.length < 5 && abcItems.length > chartItems.length) chartItems = abcItems.slice(0, 5);
  if (abcItems.length > 0 && chartItems.length === 1 && abcItems.length > 1) chartItems = abcItems.slice(0, Math.min(5, abcItems.length)); // Se só 1 bateu 80%, mas tem mais itens, força mostrar eles no gráfico
  if (chartItems.length > 30) chartItems = chartItems.slice(0, 30);

  const maxVal = chartItems.length > 0 ? chartItems[0].total : 1;

  return (
    <div className="mt-4 space-y-6">
      <div className="rounded-lg border bg-card p-4">
        <h3 className="font-semibold mb-4 text-lg text-slate-800">Gráfico Pareto (Itens mais representativos)</h3>
        <div className="h-64 flex items-end gap-2 pb-6 relative pt-10 border-b border-l px-2 mx-16">
          {/* Linhas de grade no mesmo espaço vertical usado pelas barras */}
          <div className="absolute left-2 right-2 top-10 bottom-6 pointer-events-none">
            <div className="absolute top-0 left-0 w-full border-t border-dashed border-slate-200"></div>
            <div className="absolute top-1/4 left-0 w-full border-t border-dashed border-slate-200"></div>
            <div className="absolute top-1/2 left-0 w-full border-t border-dashed border-slate-200"></div>
            <div className="absolute top-3/4 left-0 w-full border-t border-dashed border-slate-200"></div>
          </div>
          
          {/* Eixo Y esquerdo (Valores) */}
          <div className="absolute -left-20 top-10 bottom-6 flex flex-col justify-between text-[10px] text-muted-foreground">
            <span>{fmtBRL(maxVal)}</span>
            <span>{fmtBRL(maxVal * 0.75)}</span>
            <span>{fmtBRL(maxVal * 0.5)}</span>
            <span>{fmtBRL(maxVal * 0.25)}</span>
            <span>R$ 0</span>
          </div>

          {/* Eixo Y direito (%) */}
          <div className="absolute -right-10 top-10 bottom-6 flex flex-col justify-between text-[10px] text-blue-600 font-medium text-right">
            <span>100%</span>
            <span>75%</span>
            <span>50%</span>
            <span>25%</span>
            <span>0%</span>
          </div>

          {chartItems.map((i: any) => {
            const hPct = (i.total / maxVal) * 100;
            return (
              <div key={i.id} className="relative flex-1 flex flex-col justify-end group h-full z-0">
                <div className="relative z-0 bg-slate-300 hover:bg-slate-400 transition-colors w-full rounded-t-sm" style={{ height: `${Math.max(0, Math.min(100, hPct))}%`, minHeight: '1px' }}></div>
                <div className="absolute -bottom-5 w-full text-center text-[10px] text-muted-foreground truncate" title={`Item ${i.position}`}>{i.position}</div>

                {/* Tooltip */}
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block w-48 bg-slate-800 text-white text-xs p-2 rounded shadow-xl z-50 pointer-events-none">
                  <div className="font-bold mb-1">Item {i.position}</div>
                  <div className="truncate mb-1">{i.descricao}</div>
                  <div className="flex justify-between text-blue-200"><span>Total:</span> <span>{fmtBRL(i.total)}</span></div>
                  <div className="flex justify-between text-blue-200"><span>Peso:</span> <span>{i.peso.toFixed(2)}%</span></div>
                  <div className="flex justify-between font-bold text-white border-t border-slate-600 mt-1 pt-1"><span>Acumulado:</span> <span>{i.acumulado.toFixed(2)}%</span></div>
                </div>
              </div>
            );
          })}

          {/* Uma única camada sobre todas as barras evita que um contêiner de barra
              cubra o segmento da linha iniciado no item anterior. */}
          <div className="pointer-events-none absolute left-2 right-2 top-10 bottom-6 z-20">
            <svg className="block h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <polyline
                points={chartItems.map((i: any, idx: number) => `${((idx + 0.5) / chartItems.length) * 100},${100 - i.acumulado}`).join(" ")}
                fill="none"
                stroke="#2563eb"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {chartItems.map((i: any, idx: number) => (
              <span
                key={`abc-point-${i.id}`}
                className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue-600 shadow-[0_0_0_2px_white]"
                style={{ left: `${((idx + 0.5) / chartItems.length) * 100}%`, top: `${100 - i.acumulado}%` }}
                aria-hidden="true"
              />
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-lg border bg-card overflow-hidden">
        <div className="border-b bg-slate-50 px-4 py-3">
          <div className="mb-2 text-sm font-semibold text-slate-800">Legenda da Curva ABC</div>
          <div className="grid gap-2 text-xs sm:grid-cols-3">
            {(Object.keys(ABC_GROUP_STYLES) as AbcGroup[]).map(group => {
              const style = ABC_GROUP_STYLES[group];
              return (
                <div key={group} className={`flex items-center gap-2 rounded-md border px-3 py-2 ${style.badge}`}>
                  <span className="flex size-6 items-center justify-center rounded-full border-2 border-current font-bold">{style.label}</span>
                  <span>{style.description}</span>
                </div>
              );
            })}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="budget-table min-w-[1000px]">
            <thead className="bg-muted text-muted-foreground text-xs uppercase">
              <tr>
                <th className="w-12 text-center">Item</th>
                <th className="w-20 text-center">Grupo</th>
                <th>Código</th>
                <th className="min-w-[300px]">Descrição</th>
                <th className="text-center">Und</th>
                <th className="num">Qtd</th>
                <th className="num">Preço Unit S/BDI</th>
                <th className="num">Preço Unit C/BDI</th>
                <th className="num">Total</th>
                <th className="num">Peso %</th>
                <th className="num">Peso Acum</th>
              </tr>
            </thead>
            <tbody>
              {abcItems.map((i: any, index: number) => {
                const grupo = abcGroupFor(index, abcItems);
                const groupStyle = ABC_GROUP_STYLES[grupo];
                
                return (
                  <tr key={i.id} className={`border-l-4 ${grupo === "A" ? "border-red-400" : grupo === "B" ? "border-amber-400" : "border-emerald-400"} ${groupStyle.row}`}>
                    <td className="text-center font-medium">{i.position}</td>
                    <td className="text-center"><span className={`inline-flex min-w-8 items-center justify-center rounded-full border px-2 py-1 text-xs font-bold ${groupStyle.badge}`}>{grupo}</span></td>
                    <td className="font-mono text-xs">{i.fonte} - {i.codigo}</td>
                    <td className="text-xs">{i.descricao}</td>
                    <td className="text-center">{i.unidade}</td>
                    <td className="num">{i.quantidade.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}</td>
                    <td className="num">{fmtBRL(i.preco_unitario)}</td>
                    <td className="num font-medium">{fmtBRL(i.precoCBdi)}</td>
                    <td className="num font-bold text-slate-800">{fmtBRL(i.total)}</td>
                    <td className="num">{i.peso.toFixed(2)}%</td>
                    <td className="num font-medium text-blue-700">{i.acumulado.toFixed(2)}%</td>
                  </tr>
                );
              })}
              <tr className="bg-primary/10 font-bold text-sm">
                <td colSpan={8} className="text-right py-3 pr-4">TOTAL GERAL CURVA ABC</td>
                <td className="num text-primary">{fmtBRL(totalGeral)}</td>
                <td className="num text-primary">100%</td>
                <td></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
