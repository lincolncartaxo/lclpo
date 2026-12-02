import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { fmtBRL } from "@/lib/format";
import { Search, ChevronLeft, ChevronRight, Layers, Plus, Trash2, Copy, Pencil, Share2 } from "lucide-react";
import { toast } from "sonner";
import { ShareDialog } from "@/components/ShareDialog";
import { pageMetadata } from "@/lib/route-metadata";

export const Route = createFileRoute("/_authenticated/bases")({
  head: () => pageMetadata("Bases de preços", "Consulte insumos, composições e preços por UF, mês e regime tributário no LclPlan."),
  component: Bases,
});

const UFS = ["AC","AL","AM","AP","BA","CE","DF","ES","GO","MA","MG","MS","MT","PA","PB","PE","PI","PR","RJ","RN","RO","RR","RS","SC","SE","SP","TO"];
const FONTES = ["SINAPI", "DER", "SICRO3", "SBC", "ORSE", "PRÓPRIA", "Outras"];
const PAGE_SIZE = 10;
const PROPRIA = "PRÓPRIA";
const isPropriaFonte = (fonte: unknown) => {
  const value = String(fonte ?? "").toUpperCase();
  return value === PROPRIA || value === "PROPRIA";
};
// O catálogo novo usa a chave canônica YYYY-MM; migrations antigas aceitavam
// YYYY-MM-01, por isso normalizamos os dois formatos sem acrescentar dia.
const toMesRef = (mes: string) => {
  if (!mes) return mes;
  const match = mes.match(/^(\d{4}-\d{2})/);
  return match?.[1] ?? mes;
};

function Filtros({
  uf, setUf, mes, setMes, fonte, setFonte,
}: {
  uf: string; setUf: (v: string) => void;
  mes: string; setMes: (v: string) => void;
  fonte: string; setFonte: (v: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-3 items-end mb-4">
      <div className="grid gap-1">
        <Label className="text-xs text-muted-foreground">Estado</Label>
        <Select value={uf} onValueChange={setUf}>
          <SelectTrigger className="w-28"><SelectValue placeholder="UF" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__all">Todos</SelectItem>
            {UFS.map(u => <SelectItem key={u} value={u}>{u}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1">
        <Label className="text-xs text-muted-foreground">Mês de Referência</Label>
        <Input type="month" className="w-40" value={mes} onChange={e => setMes(e.target.value)} />
      </div>
      <div className="grid gap-1">
        <Label className="text-xs text-muted-foreground">Fonte</Label>
        <Select value={fonte} onValueChange={setFonte}>
          <SelectTrigger className="w-36"><SelectValue placeholder="Fonte" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__all">Todas</SelectItem>
            {FONTES.map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function Bases() {
  const [uf, setUf] = useState<string>("__all");
  const [mes, setMes] = useState<string>("");
  const [fonte, setFonte] = useState<string>("__all");
  const [reloadKey, setReloadKey] = useState(0);
  const bump = () => setReloadKey(k => k + 1);

  return (
    <div className="p-8">
      <h1 className="text-2xl font-semibold">Bases de Preços</h1>
      <p className="text-sm text-muted-foreground mb-6">Composições e insumos referenciais. Filtre por estado, mês e fonte.</p>

      <Filtros uf={uf} setUf={setUf} mes={mes} setMes={setMes} fonte={fonte} setFonte={setFonte} />

      <Tabs defaultValue="composicoes">
        <TabsList>
          <TabsTrigger value="composicoes">Composições</TabsTrigger>
          <TabsTrigger value="insumos">Insumos</TabsTrigger>
        </TabsList>
        <TabsContent value="composicoes"><CompList uf={uf} mes={mes} fonte={fonte} reloadKey={reloadKey} onReload={bump} /></TabsContent>
        <TabsContent value="insumos"><InsList uf={uf} mes={mes} fonte={fonte} reloadKey={reloadKey} onReload={bump} /></TabsContent>
      </Tabs>
    </div>
  );
}

function usePaged<T = any>(
  table: "base_composicoes" | "base_insumos",
  columns: string,
  { uf, mes, fonte, q, page, reloadKey }: { uf: string; mes: string; fonte: string; q: string; page: number; reloadKey: number },
) {
  const [rows, setRows] = useState<T[]>([]);
  const [count, setCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const from = (page - 1) * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      
      const isInsumo = table === 'base_insumos';
      const tableName = isInsumo ? 'precos_historicos_insumos' : 'precos_historicos_composicoes';
      const metaTable = isInsumo ? 'catalogo_insumos' : 'catalogo_composicoes';
      const codeColumn = isInsumo ? 'codigo_insumo' : 'codigo_composicao';
      const metaCodeColumn = 'codigo';

      // Composições PRÓPRIAS não possuem uma linha em precos_historicos_composicoes:
      // seu custo é calculado pelos itens analíticos do catálogo.
      if (!isInsumo && fonte === PROPRIA) {
        let ownQuery: any = (supabase as any).from('catalogo_composicoes')
          .select('codigo,descricao,unidade,fonte,organization_id', { count: 'estimated' })
          .in('fonte', [PROPRIA, 'PROPRIA']).range(from, to);
        if (q.trim()) ownQuery = ownQuery.or(`codigo.ilike.%${q.trim()}%,descricao.ilike.%${q.trim()}%`);
        const { data: ownRows, count: ownCount, error: ownError } = await ownQuery;
        if (ownError) {
          toast.error(`Erro ao consultar composições próprias: ${ownError.message}`);
          if (!cancelled) { setRows([]); setCount(0); }
          return;
        }
        const effectiveUf = uf === '__all' ? 'PB' : uf;
        const effectiveMes = toMesRef(mes || '');
        const pricedOwnRows = await Promise.all((ownRows ?? []).map(async (r: any) => {
          const [{ data: desonerado, error: desoneradoError }, { data: naoDesonerado, error: naoDesoneradoError }] = await Promise.all([
            supabase.rpc('calcular_custo_composicao', { p_fonte: r.fonte, p_codigo: r.codigo, p_uf: effectiveUf, p_mes_ref: effectiveMes, p_regime: 'desonerado' }),
            supabase.rpc('calcular_custo_composicao', { p_fonte: r.fonte, p_codigo: r.codigo, p_uf: effectiveUf, p_mes_ref: effectiveMes, p_regime: 'nao_desonerado' }),
          ]);
          if (desoneradoError || naoDesoneradoError) throw (desoneradoError ?? naoDesoneradoError);
          return {
          id: `${r.fonte}:${r.codigo}`,
          codigo: r.codigo,
          fonte: r.fonte,
          uf: null,
          mes_ref: null,
          descricao: r.descricao,
          unidade: r.unidade,
          custo_nao_desonerado: Number(naoDesonerado ?? 0),
          preco_desonerado: Number(desonerado ?? 0),
          preco_nao_desonerado: Number(naoDesonerado ?? 0),
          custo_desonerado: Number(desonerado ?? 0),
          };
        })).catch((error: any) => {
          if (!cancelled) toast.error(`Erro ao calcular composição própria: ${error?.message ?? "função de cálculo indisponível"}`);
          return [];
        });
        if (cancelled) return;
        setRows(pricedOwnRows as any);
        setCount(ownCount ?? 0);
        return;
      }

      // Não usar relação aninhada aqui: instalações antigas podem ter FKs
      // diferentes ou cache de schema desatualizado no PostgREST.
      let query: any = (supabase as any).from(tableName).select('*', { count: "estimated" }).range(from, to);
      if (fonte !== "__all") query = query.eq("fonte", fonte);
      if (uf !== "__all") query = query.eq("uf", uf);
      if (mes) query = query.eq("mes_ref", toMesRef(mes));

      let matchingCodes: string[] | null = null;
      if (q.trim()) {
        const term = `%${q.trim()}%`;
        const [{ data: codeRows, error: codeError }, { data: descRows, error: descError }] = await Promise.all([
          (supabase as any).from(metaTable).select(metaCodeColumn).ilike(metaCodeColumn, term),
          (supabase as any).from(metaTable).select(metaCodeColumn).ilike("descricao", term),
        ]);
        if (codeError || descError) {
          const searchError = codeError ?? descError;
          console.error("Erro ao pesquisar catálogo", searchError);
          toast.error(`Erro ao pesquisar a base: ${searchError.message}`);
          setRows([]);
          setCount(0);
          return;
        }
        matchingCodes = Array.from(new Set([...(codeRows ?? []), ...(descRows ?? [])].map((r: any) => String(r.codigo))));
        if (!matchingCodes.length) {
          if (!cancelled) { setRows([]); setCount(0); }
          return;
        }
        query = query.in(codeColumn, matchingCodes);
      }
      const { data, count: c, error } = await query;
      if (error) {
        console.error("Erro ao consultar base de preços", error);
        toast.error(`Erro ao consultar a base: ${error.message}`);
        if (!cancelled) { setRows([]); setCount(0); }
        return;
      }
      
      const codes = (data || []).map((r: any) => String(r[codeColumn])).filter(Boolean);
      let metadataQuery: any = (supabase as any).from(metaTable).select("codigo,descricao,unidade").in(metaCodeColumn, codes);
      if (fonte !== "__all") metadataQuery = metadataQuery.eq("fonte", fonte);
      const { data: metadata, error: metadataError } = codes.length
        ? await metadataQuery
        : { data: [], error: null };
      if (metadataError) {
        console.error("Erro ao consultar descrições do catálogo", metadataError);
        toast.error(`Erro ao consultar descrições: ${metadataError.message}`);
        if (!cancelled) { setRows([]); setCount(0); }
        return;
      }
      const metadataMap = new Map<string, any>((metadata ?? []).map((r: any) => [String(r.codigo), r]));
      const flat = (data || []).map((r: any) => ({
        // A instalação legada não possui id nas tabelas históricas de preços.
        id: `${r.fonte}|${r.codigo_insumo || r.codigo_composicao}|${r.uf}|${r.mes_ref}`,
        codigo: r.codigo_insumo || r.codigo_composicao,
        fonte: r.fonte,
        uf: r.uf,
        mes_ref: r.mes_ref,
        descricao: metadataMap.get(String(r[codeColumn]))?.descricao || '',
        unidade: metadataMap.get(String(r[codeColumn]))?.unidade || '',
        preco_desonerado: r.preco_desonerado || 0,
        preco_nao_desonerado: r.preco_nao_desonerado || 0,
        custo_desonerado: r.custo_desonerado || 0,
        custo_nao_desonerado: r.custo_nao_desonerado || 0,
        origem: r.catalogo_insumos?.origem || ''
      }));
      if (cancelled) return;
      setRows(flat as any);
      setCount(c ?? 0);
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [table, columns, uf, mes, fonte, q, page, reloadKey]);
  return { rows, count };
}

function Pager({ page, setPage, count }: { page: number; setPage: (n: number) => void; count: number }) {
  const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  return (
    <div className="flex items-center justify-between p-2 text-sm">
      <span className="text-muted-foreground">{count} registro(s) · página {page} de {totalPages}</span>
      <div className="flex gap-1">
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
          <ChevronLeft className="size-4" />
        </Button>
        <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}

// Trunca em 2 casas (padrão SINAPI); arredonda antes para evitar erro de ponto flutuante.

async function computeCompTotals(comp: { codigo: string; fonte: string; uf?: string | null; mes_ref?: string | null }, uf: string, mes: string) {
  const args = { p_fonte: comp.fonte, p_codigo: comp.codigo, p_uf: uf === "__all" ? (comp.uf || "PB") : uf, p_mes_ref: toMesRef(mes || comp.mes_ref || "") || "" };
  const [{ data: deson, error: desonError }, { data: naoDeson, error: naoDesonError }] = await Promise.all([
    supabase.rpc("calcular_custo_composicao", { ...args, p_regime: "desonerado" }),
    supabase.rpc("calcular_custo_composicao", { ...args, p_regime: "nao_desonerado" }),
  ]);
  if (desonError || naoDesonError) throw (desonError ?? naoDesonError);
  return { deson: Number(deson) || 0, nao_deson: Number(naoDeson) || 0 };
}

function CompList({ uf, mes, fonte, reloadKey, onReload }: { uf: string; mes: string; fonte: string; reloadKey: number; onReload: () => void }) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [cpuRow, setCpuRow] = useState<any | null>(null);
  const [openNew, setOpenNew] = useState(false);
  const [confirmDel, setConfirmDel] = useState<any | null>(null);
  const [editRow, setEditRow] = useState<any | null>(null);
  const [shareRow, setShareRow] = useState<any | null>(null);
  const [computed, setComputed] = useState<Record<string, { deson: number; nao_deson: number }>>({});
  const [latestMes, setLatestMes] = useState<Record<string, string>>({});
  const effUf = uf === "__all" ? "PB" : uf;
  useEffect(() => { setPage(1); }, [uf, mes, fonte, q]);
  const fmtMes = (m?: string | null) => { if (!m) return "—"; const [y, mo] = m.split("-"); return mo ? `${mo}/${y}` : m; };
  const { rows, count } = usePaged<any>(
    "base_composicoes",
    "id,codigo,descricao,unidade,custo_desonerado,custo_nao_desonerado,uf,mes_ref,fonte",
    { uf, mes, fonte, q, page, reloadKey },
  );
  useEffect(() => {
    if (mes) return;
    const fontes = Array.from(new Set(rows.map((r: any) => r.fonte))).filter(f => !isPropriaFonte(f));
    (async () => {
      const out: Record<string, string> = {};
      await Promise.all(fontes.map(async (f) => {
        const { data } = await (supabase as any).from("precos_historicos_insumos").select("mes_ref").eq("fonte", f).eq("uf", effUf).order("mes_ref", { ascending: false }).limit(1);
        out[f] = (data?.[0] as any)?.mes_ref ?? "";
      }));
      setLatestMes(out);
    })();
  }, [rows, effUf, mes]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const entries = await Promise.all(rows.map(async (r: any) => {
        if (!isPropriaFonte(r.fonte)) {
          return [r.id, { deson: Number(r.custo_desonerado) || 0, nao_deson: Number(r.custo_nao_desonerado) || 0 }] as const;
        }
        if (Number(r.custo_desonerado) > 0 || Number(r.custo_nao_desonerado) > 0) {
          return [r.id, { deson: Number(r.custo_desonerado) || 0, nao_deson: Number(r.custo_nao_desonerado) || 0 }] as const;
        }
        return [r.id, await computeCompTotals(r, uf, mes)] as const;
        }));
        if (cancelled) return;
        const map: Record<string, { deson: number; nao_deson: number }> = {};
        entries.forEach(([id, v]) => { map[id] = v; });
        setComputed(map);
      } catch (error: any) {
        if (!cancelled) toast.error(`Erro ao calcular composição própria: ${error?.message ?? "função de cálculo indisponível"}`);
      }
    })();
    return () => { cancelled = true; };
  }, [rows, uf, mes]);

  const remove = async (r: any) => {
    const { error } = await (supabase as any).from("catalogo_composicao_itens").delete().eq("fonte", PROPRIA).eq("codigo_composicao", r.codigo);
    if (error) return toast.error(error.message);
    const { error: e2 } = await (supabase as any).from("catalogo_composicoes").delete().eq("fonte", PROPRIA).eq("codigo", r.codigo);
    if (e2) return toast.error(e2.message);
    toast.success("Composição excluída"); setConfirmDel(null); onReload();
  };

  const duplicate = async (r: any) => {
    const codigo = window.prompt("Código da nova composição", `${r.codigo}-COPIA`);
    if (!codigo?.trim()) return;
    const { error } = await (supabase as any).rpc("duplicar_composicao_propria", {
      p_fonte_origem: r.fonte, p_codigo_origem: r.codigo, p_codigo: codigo.trim(), p_descricao: `${r.descricao} - Cópia`,
    });
    if (error) return toast.error(error.message);
    toast.success("Composição duplicada como modelo"); onReload();
  };

  return (
    <div className="mt-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="relative max-w-md flex-1">
          <Search className="absolute left-2 top-2.5 size-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Buscar código ou descrição…" value={q} onChange={(e)=>setQ(e.target.value)} />
        </div>
        <Button onClick={()=>setOpenNew(true)}><Plus className="mr-2 size-4" />Nova composição</Button>
      </div>
      <div className="overflow-x-auto rounded border">
        <table className="budget-table">
          <thead><tr>
            <th>Fonte</th><th>UF</th><th>Mês</th><th>Código</th><th>Descrição</th><th>Unid.</th>
            <th className="num">Desonerado</th><th className="num">Não Desonerado</th><th style={{width:90}}></th>
          </tr></thead>
          <tbody>{rows.map((r,i)=> {
            const c = computed[r.id];
            const d = (c?.deson ?? Number(r.custo_desonerado)) || 0;
            const n = (c?.nao_deson ?? Number(r.custo_nao_desonerado)) || 0;
            return (
              <tr key={i} className="hover:bg-muted/30">
                <td>{r.fonte}</td><td>{r.uf ?? effUf}</td><td>{fmtMes(r.mes_ref ?? (mes ? toMesRef(mes) : latestMes[r.fonte]))}</td>
                <td>
                  <button className="inline-flex items-center gap-1 text-primary hover:underline" onClick={()=>setCpuRow(r)} title="Composição de Preço Unitário">
                    <Layers className="size-3" />{r.codigo}
                  </button>
                </td>
                <td>{r.descricao}</td><td>{r.unidade}</td>
                <td className="num">{fmtBRL(d)}</td>
                <td className="num">{fmtBRL(n)}</td>
                <td className="text-right">
                  {isPropriaFonte(r.fonte) && (
                    <div className="flex justify-end gap-2">
                      <button onClick={()=>duplicate(r)} className="text-primary hover:opacity-70" title="Duplicar como modelo"><Copy className="size-4"/></button>
                      <button onClick={()=>setShareRow(r)} className="text-primary hover:opacity-70" title="Compartilhar com outra empresa"><Share2 className="size-4"/></button>
                      <button onClick={()=>setEditRow(r)} className="text-primary hover:opacity-70" title="Editar composição"><Pencil className="size-4"/></button>
                      <button onClick={()=>setConfirmDel(r)} className="text-destructive hover:opacity-70" title="Excluir"><Trash2 className="size-4"/></button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}</tbody>
        </table>
        {rows.length === 0 && <div className="p-6 text-center text-sm text-muted-foreground">Nenhum registro para os filtros selecionados.</div>}
        <Pager page={page} setPage={setPage} count={count} />
      </div>

      <CpuSheet row={cpuRow} uf={uf} mes={mes} onClose={()=>setCpuRow(null)} />
      <NovaComposicaoDialog open={openNew} setOpen={setOpenNew} onCreated={onReload} />
      <ShareDialog target={shareRow ? { kind: "composicao", fonte: shareRow.fonte, codigo: shareRow.codigo, label: `${shareRow.codigo} — ${shareRow.descricao}` } : null} onClose={()=>setShareRow(null)} />
      <EditarComposicaoDialog row={editRow} onClose={()=>setEditRow(null)} onSaved={()=>{ setEditRow(null); onReload(); }} />
      <ConfirmDeleteDialog
        open={!!confirmDel}
        title="Excluir composição"
        message={confirmDel ? `Excluir a composição "${confirmDel.codigo} — ${confirmDel.descricao}" e sua CPU?` : ""}
        onCancel={()=>setConfirmDel(null)}
        onConfirm={()=>confirmDel && remove(confirmDel)}
      />
    </div>
  );
}

function InsList({ uf, mes, fonte, reloadKey, onReload }: { uf: string; mes: string; fonte: string; reloadKey: number; onReload: () => void }) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [openNew, setOpenNew] = useState(false);
  const [confirmDel, setConfirmDel] = useState<any | null>(null);
  useEffect(() => { setPage(1); }, [uf, mes, fonte, q]);
  const { rows, count } = usePaged<any>(
    "base_insumos",
    "id,codigo,descricao,unidade,preco_desonerado,preco_nao_desonerado,origem,uf,mes_ref,fonte",
    { uf, mes, fonte, q, page, reloadKey },
  );
  const remove = async (r: any) => {
    const { error } = await (supabase as any).from("catalogo_insumos").delete().eq("fonte", PROPRIA).eq("codigo", r.codigo);
    if (error) return toast.error(error.message);
    toast.success("Insumo excluído"); setConfirmDel(null); onReload();
  };
  return (
    <div className="mt-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="relative max-w-md flex-1">
          <Search className="absolute left-2 top-2.5 size-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Buscar código ou descrição…" value={q} onChange={(e)=>setQ(e.target.value)} />
        </div>
        <Button onClick={()=>setOpenNew(true)}><Plus className="mr-2 size-4" />Novo insumo</Button>
      </div>
      <div className="overflow-x-auto rounded border">
        <table className="budget-table">
          <thead><tr>
            <th>Fonte</th><th>UF</th><th>Mês</th><th>Código</th><th>Descrição</th><th>Unid.</th><th>Origem</th>
            <th className="num">Desonerado</th><th className="num">Não Desonerado</th><th style={{width:90}}></th>
          </tr></thead>
          <tbody>{rows.map((r,i)=>(
            <tr key={i}>
              <td>{r.fonte}</td><td>{r.uf ?? "—"}</td><td>{r.mes_ref ? `${String(r.mes_ref).slice(5,7)}/${String(r.mes_ref).slice(0,4)}` : "—"}</td>
              <td>{r.codigo}</td><td>{r.descricao}</td><td>{r.unidade}</td><td>{r.origem ?? "—"}</td>
              <td className="num">{fmtBRL(r.preco_desonerado)}</td>
              <td className="num">{fmtBRL(r.preco_nao_desonerado)}</td>
              <td className="text-right">
                {r.fonte === PROPRIA && (
                  <button onClick={()=>setConfirmDel(r)} className="text-destructive hover:opacity-70"><Trash2 className="size-4"/></button>
                )}
              </td>
            </tr>
          ))}</tbody>
        </table>
        {rows.length === 0 && <div className="p-6 text-center text-sm text-muted-foreground">Nenhum registro para os filtros selecionados.</div>}
        <Pager page={page} setPage={setPage} count={count} />
      </div>
      <NovoInsumoDialog open={openNew} setOpen={setOpenNew} onCreated={onReload} />
      <ConfirmDeleteDialog
        open={!!confirmDel}
        title="Excluir insumo"
        message={confirmDel ? `Excluir o insumo "${confirmDel.codigo} — ${confirmDel.descricao}"?` : ""}
        onCancel={()=>setConfirmDel(null)}
        onConfirm={()=>confirmDel && remove(confirmDel)}
      />
    </div>
  );
}

/* ---------- CPU SHEET (somente composições) ---------- */
function CpuSheet({ row, uf, mes, onClose }: { row: any | null; uf: string; mes: string; onClose: () => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!row) { setRows([]); return; }
    setLoading(true);
    (async () => {
      const { data: itens } = await (supabase as any)
        .from("catalogo_composicao_itens")
        .select("*")
        .in("fonte", Array.from(new Set([row.fonte, PROPRIA, "PROPRIA"])) )
        .eq("codigo_composicao", row.codigo);

      if (!itens || itens.length === 0) {
        setRows([]);
        setLoading(false);
        return;
      }

      const effUf = uf === "__all" ? (row.uf || "PB") : uf;
      const effMes = toMesRef(mes || row.mes_ref || "");
      const rowsWithPrices = await Promise.all(itens.map(async (i: any) => {
        let fonteItem = String(i.fonte_item || "");
        const codeVariants = Array.from(new Set([String(i.codigo_item), String(i.codigo_item).padStart(8, "0")]));
        let prices: any[] = [];
        if (!fonteItem && isPropriaFonte(row.fonte)) {
          if (i.tipo_item === "INSUMO") {
            let priceQuery: any = (supabase as any).from("precos_historicos_insumos")
              .select("fonte,preco_desonerado,preco_nao_desonerado,uf,mes_ref")
              .in("codigo_insumo", codeVariants).in("uf", [effUf, "BR"]);
            if (effMes) priceQuery = priceQuery.eq("mes_ref", effMes);
            else priceQuery = priceQuery.order("mes_ref", { ascending: false });
            const { data } = await priceQuery.order("uf", { ascending: false }).limit(1);
            prices = data ?? [];
            fonteItem = prices[0]?.fonte ?? "";
          }
          if (!fonteItem) {
            const sourceTable = i.tipo_item === "COMPOSICAO" ? "catalogo_composicoes" : "catalogo_insumos";
            const { data: sources } = await (supabase as any).from(sourceTable).select("fonte").in("codigo", codeVariants).neq("fonte", PROPRIA).limit(1);
            fonteItem = sources?.[0]?.fonte ?? "";
          }
        }
        fonteItem = fonteItem || String(row.fonte);
        const metaTable = i.tipo_item === "COMPOSICAO" ? "catalogo_composicoes" : "catalogo_insumos";
        const quoteMeta = i.cotacao_id
          ? (await (supabase as any).from("cotacoes_empresa").select("codigo,descricao,unidade").eq("id", i.cotacao_id).maybeSingle()).data
          : null;
        const meta = quoteMeta ?? (await (supabase as any).from(metaTable).select("codigo,descricao,unidade").eq("fonte", fonteItem).in("codigo", codeVariants).limit(1)).data?.[0];
        let deson = 0;
        let naoDeson = 0;
        if (i.tipo_item === "COMPOSICAO") {
          const desonResult = await supabase.rpc("calcular_custo_composicao", { p_fonte: fonteItem, p_codigo: String(i.codigo_item), p_uf: effUf, p_mes_ref: effMes, p_regime: "desonerado" });
          const naoResult = await supabase.rpc("calcular_custo_composicao", { p_fonte: fonteItem, p_codigo: String(i.codigo_item), p_uf: effUf, p_mes_ref: effMes, p_regime: "nao_desonerado" });
          deson = Number(desonResult.data ?? 0); naoDeson = Number(naoResult.data ?? 0);
        } else if (i.cotacao_id) {
          const { data: quotePrice } = await supabase.rpc("calcular_cotacao", { p_cotacao_id: i.cotacao_id });
          deson = Number(quotePrice ?? 0); naoDeson = Number(quotePrice ?? 0);
        } else {
          if (!prices.length || prices[0]?.fonte !== fonteItem) {
            let priceQuery: any = (supabase as any).from("precos_historicos_insumos")
              .select("fonte,preco_desonerado,preco_nao_desonerado,uf,mes_ref")
              .in("codigo_insumo", codeVariants).eq("fonte", fonteItem).in("uf", [effUf, "BR"]);
            if (effMes) priceQuery = priceQuery.eq("mes_ref", effMes);
            else priceQuery = priceQuery.order("mes_ref", { ascending: false });
            const { data } = await priceQuery.order("uf", { ascending: false }).limit(1);
            prices = data ?? [];
          }
          const price = prices?.[0];
          deson = Number(price?.preco_desonerado ?? 0); naoDeson = Number(price?.preco_nao_desonerado ?? 0);
        }
        return { ...i, fonte_item: fonteItem, descricao: meta?.descricao ?? "", unidade: meta?.unidade ?? "", preco_desonerado: deson, preco_nao_desonerado: naoDeson };
      }));

      setRows(rowsWithPrices);
      setLoading(false);
    })();
  }, [row, uf, mes]);

  // Arredonda os subtotais na mesma precisão exibida e soma os valores
  // apresentados. O truncamento linha a linha produzia 4,64 para LCL-007.
  const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
  const subtotalDeson = (r: any) => round2(Number(r.coeficiente) * Number(r.preco_desonerado || 0));
  const subtotalNaoDeson = (r: any) => round2(Number(r.coeficiente) * Number(r.preco_nao_desonerado || 0));
  const totalDeson = round2(rows.reduce((acc, r) => acc + subtotalDeson(r), 0));
  const totalNaoDeson = round2(rows.reduce((acc, r) => acc + subtotalNaoDeson(r), 0));

  return (
    <Sheet open={!!row} onOpenChange={(o)=>{ if (!o) onClose(); }}>
      <SheetContent side="right" className="sm:max-w-4xl w-full overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Composição de Preço Unitário</SheetTitle>
          <SheetDescription>
            {row ? <>{row.fonte} · {row.codigo} — {row.descricao}</> : null}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 overflow-x-auto rounded border">
          <table className="budget-table">
            <thead><tr>
              <th>Fonte</th><th>Tipo</th><th>Código</th><th>Descrição</th><th>Un.</th><th className="num">Coef.</th>
              <th className="num">Pr. Deson.</th><th className="num">Tot. Deson.</th>
              <th className="num">Pr. Não Deson.</th><th className="num">Tot. Não Deson.</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.fonte_item ?? "—"}</td><td>{r.tipo_item ?? "—"}</td>
                  <td>{r.codigo_item ?? "—"}</td>
                  <td>{r.descricao}</td>
                  <td>{r.unidade ?? "—"}</td>
                  <td className="num">{Number(r.coeficiente).toLocaleString("pt-BR",{minimumFractionDigits:4,maximumFractionDigits:6})}</td>
                  <td className="num">{fmtBRL(r.preco_desonerado)}</td>
                  <td className="num">{fmtBRL(subtotalDeson(r))}</td>
                  <td className="num">{fmtBRL(r.preco_nao_desonerado)}</td>
                  <td className="num">{fmtBRL(subtotalNaoDeson(r))}</td>
                </tr>
              ))}
              {!loading && rows.length === 0 && (
                <tr><td colSpan={10} className="text-center text-muted-foreground py-6 text-xs italic">
                  Nenhum item de composição cadastrado para este código.
                </td></tr>
              )}
            </tbody>
            {rows.length > 0 && (
              <tfoot>
                <tr className="font-semibold bg-muted/50">
                  <td colSpan={7} className="text-right">Total</td>
                  <td className="num">{fmtBRL(totalDeson)}</td>
                  <td></td>
                  <td className="num">{fmtBRL(totalNaoDeson)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        <p className="text-xs text-muted-foreground mt-3">Os preços dos insumos são aplicados conforme regime, UF e mês do orçamento ao usar a composição.</p>
      </SheetContent>
    </Sheet>
  );
}

/* ---------- ITEM PICKER (busca em base_insumos OU base_composicoes) ---------- */
type PickedItem = {
  tipo: "INSUMO" | "COMPOSICAO";
  fonte: string;
  codigo: string;
  cotacao_id?: string;
  descricao: string;
  unidade: string | null;
  preco_desonerado: number;
  preco_nao_desonerado: number;
};

const searchKeywords = (value: string) => value.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9_/-]+/g) ?? [];
const quoteTipo = (value: string | null | undefined): "INSUMO" | "COMPOSICAO" =>
  String(value).toLowerCase().includes("compos") ? "COMPOSICAO" : "INSUMO";

function ItemPickerDialog({
  open, setOpen, uf, mes_ref, onPick,
}: {
  open: boolean; setOpen: (v: boolean) => void;
  uf: string; mes_ref: string;
  onPick: (item: PickedItem) => void;
}) {
  const [tipo, setTipo] = useState<"INSUMO" | "COMPOSICAO">("INSUMO");
  const [fonte, setFonte] = useState("__all");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<PickedItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => { if (!open) { setQ(""); setResults([]); } }, [open]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(async () => {
      if (!q.trim()) { setResults([]); return; }
      setLoading(true);
      if (fonte === "COTAÇÃO") {
        const codeQuery = (supabase as any).from("cotacoes_empresa")
          .select("id,codigo,descricao,unidade,tipo_item")
          .order("updated_at", { ascending: false }).limit(20);
        const descriptionQuery = (supabase as any).from("cotacoes_empresa")
          .select("id,codigo,descricao,unidade,tipo_item")
          .order("updated_at", { ascending: false }).limit(20);
        codeQuery.ilike("codigo", `%${q.trim()}%`);
        const keywords = searchKeywords(q);
        keywords.forEach(keyword => { descriptionQuery.ilike("descricao", `%${keyword}%`); });
        const [{ data: byCode }, { data: byDescription }] = await Promise.all([codeQuery, descriptionQuery]);
        const data = Array.from(new Map([...(byCode ?? []), ...(byDescription ?? [])].map((row: any) => [row.id, row])).values());
        const quoteRows = await Promise.all((data ?? []).map(async (row: any) => {
          const [{ data: quote }, { data: proposals }] = await Promise.all([
            (supabase as any).from("cotacoes_empresa").select("metodo_calculo").eq("id", row.id).single(),
            (supabase as any).from("cotacao_propostas").select("valor").eq("cotacao_id", row.id),
          ]);
          const values = (proposals ?? []).map((p: any) => Number(p.valor)).filter(Number.isFinite);
          let price = 0;
          if (values.length && quote?.metodo_calculo === "menor") price = Math.min(...values);
          else if (values.length && quote?.metodo_calculo === "media") price = values.reduce((sum: number, value: number) => sum + value, 0) / values.length;
          else if (values.length) {
            const sorted = [...values].sort((a, b) => a - b);
            const middle = Math.floor(sorted.length / 2);
            price = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
          }
          return {
            tipo: quoteTipo(row.tipo_item), fonte: "COTAÇÃO", cotacao_id: row.id, codigo: row.codigo || row.id.slice(0, 8),
            descricao: row.descricao, unidade: row.unidade,
            preco_desonerado: Number(price) || 0, preco_nao_desonerado: Number(price) || 0,
          } as PickedItem;
        }));
        setResults(quoteRows); setLoading(false); return;
      }
      const isInsumo = tipo === "INSUMO";
      const catalogTable = isInsumo ? "catalogo_insumos" : "catalogo_composicoes";
      const priceTable = isInsumo ? "precos_historicos_insumos" : "precos_historicos_composicoes";
      const codeColumn = isInsumo ? "codigo_insumo" : "codigo_composicao";
      const priceColumns = isInsumo ? "preco_desonerado,preco_nao_desonerado" : "custo_desonerado,custo_nao_desonerado";
      const baseQuery = () => (supabase as any).from(catalogTable).select("codigo,descricao,unidade,fonte").limit(20);
      const codeQuery: any = baseQuery();
      if (fonte !== "__all") codeQuery.eq("fonte", fonte);
      codeQuery.ilike("codigo", `%${q.trim()}%`);
      let descriptionQuery: any = baseQuery();
      if (fonte !== "__all") descriptionQuery = descriptionQuery.eq("fonte", fonte);
      const keywords = searchKeywords(q);
      keywords.forEach(keyword => { descriptionQuery = descriptionQuery.ilike("descricao", `%${keyword}%`); });
      const [byCode, byDescription] = await Promise.all([codeQuery, descriptionQuery]);
      const catalogo = Array.from(new Map([...(byCode.data ?? []), ...(byDescription.data ?? [])].map((row: any) => [`${row.fonte}|${row.codigo}`, row])).values());
      const codes = catalogo.map((d: any) => d.codigo).filter(Boolean);
      if (!codes.length) { setResults([]); setLoading(false); return; }
      let priceQuery: any = (supabase as any).from(priceTable).select(`fonte,${codeColumn},${priceColumns}`).in(codeColumn, codes).limit(100);
      if (fonte !== "__all") priceQuery = priceQuery.eq("fonte", fonte);
      if (uf) priceQuery = priceQuery.eq("uf", uf);
      if (mes_ref) priceQuery = priceQuery.eq("mes_ref", mes_ref);
      const { data: prices } = await priceQuery;
      const resultMap = new Map<string, PickedItem>();
      (prices ?? []).forEach((price: any) => {
        const code = String(price[codeColumn]);
        const matching = catalogo.filter((row: any) => String(row.codigo) === code && (!price.fonte || row.fonte === price.fonte));
        matching.forEach((row: any) => resultMap.set(`${row.fonte}|${code}`, {
          tipo, fonte: row.fonte ?? "", codigo: code, descricao: row.descricao, unidade: row.unidade,
          preco_desonerado: Number(price[isInsumo ? "preco_desonerado" : "custo_desonerado"]) || 0,
          preco_nao_desonerado: Number(price[isInsumo ? "preco_nao_desonerado" : "custo_nao_desonerado"]) || 0,
        }));
      });
      // Itens da base própria podem não possuir registro em preços históricos.
      // Ainda assim, devem poder compor uma CPU junto com fontes referenciais.
      const semPreco = catalogo.filter((row: any) => !resultMap.has(`${row.fonte}|${row.codigo}`));
      if (semPreco.length) {
        if (isInsumo) {
          const proprios = semPreco.filter((row: any) => row.fonte === PROPRIA);
          if (proprios.length) {
            const { data: ownPrices } = await (supabase as any).from("base_propria_insumos")
              .select("codigo,preco_desonerado,preco_nao_desonerado")
              .in("codigo", proprios.map((row: any) => row.codigo));
            (ownPrices ?? []).forEach((price: any) => {
              const row = proprios.find((item: any) => String(item.codigo) === String(price.codigo));
              if (row) resultMap.set(`${row.fonte}|${row.codigo}`, {
                tipo, fonte: row.fonte, codigo: String(row.codigo), descricao: row.descricao, unidade: row.unidade,
                preco_desonerado: Number(price.preco_desonerado) || 0,
                preco_nao_desonerado: Number(price.preco_nao_desonerado) || 0,
              });
            });
          }
        } else {
          await Promise.all(semPreco.filter((row: any) => row.fonte === PROPRIA).map(async (row: any) => {
            const args = { p_fonte: PROPRIA, p_codigo: String(row.codigo), p_uf: uf || "PB", p_mes_ref: mes_ref || "" };
            const [{ data: deson }, { data: naoDeson }] = await Promise.all([
              (supabase as any).rpc("calcular_custo_composicao", { ...args, p_regime: "desonerado" }),
              (supabase as any).rpc("calcular_custo_composicao", { ...args, p_regime: "nao_desonerado" }),
            ]);
            resultMap.set(`${row.fonte}|${row.codigo}`, {
              tipo, fonte: row.fonte, codigo: String(row.codigo), descricao: row.descricao, unidade: row.unidade,
              preco_desonerado: Number(deson) || 0, preco_nao_desonerado: Number(naoDeson) || 0,
            });
          }));
        }
      }
      setResults(Array.from(resultMap.values()).slice(0, 20));
      setLoading(false);
    }, 250);
    return () => clearTimeout(t);
  }, [q, tipo, fonte, uf, mes_ref, open]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-3xl">
        <DialogHeader><DialogTitle>Selecionar item do banco</DialogTitle></DialogHeader>
        <div className="flex gap-2 items-end mb-2">
          <div className="grid gap-1">
            <Label className="text-xs">Tipo</Label>
            <Select value={tipo} onValueChange={(v) => setTipo(v as "INSUMO" | "COMPOSICAO")} disabled={fonte === "COTAÇÃO"}>
              <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="INSUMO">Insumo</SelectItem>
                <SelectItem value="COMPOSICAO">Composição</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1">
            <Label className="text-xs">Fonte</Label>
            <Select value={fonte} onValueChange={setFonte}>
              <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all">Todas as fontes</SelectItem>
                <SelectItem value="COTAÇÃO">COTAÇÃO</SelectItem>
                {FONTES.map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1 flex-1">
            <Label className="text-xs">Código ou descrição</Label>
            <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Digite para buscar…" />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Filtrando por UF: {uf || "—"} · Mês: {mes_ref || "—"}</p>
        <div className="rounded border max-h-80 overflow-y-auto mt-2">
          <table className="budget-table">
            <thead><tr><th>Fonte</th><th>Código</th><th>Descrição</th><th>Un.</th><th className="num">Deson.</th><th className="num">Não Deson.</th><th style={{width:80}}></th></tr></thead>
            <tbody>
              {results.map((r) => (
                <tr key={`${r.fonte}|${r.codigo}`}>
                  <td>{r.fonte || "—"}</td><td>{r.codigo}</td><td>{r.descricao}</td><td>{r.unidade ?? "—"}</td>
                  <td className="num">{fmtBRL(r.preco_desonerado)}</td>
                  <td className="num">{fmtBRL(r.preco_nao_desonerado)}</td>
                  <td className="text-right"><Button size="sm" onClick={() => { onPick(r); setOpen(false); }}>Selecionar</Button></td>
                </tr>
              ))}
              {!loading && results.length === 0 && (
                <tr><td colSpan={7} className="text-center text-muted-foreground py-4 text-xs italic">
                  {q.trim() ? "Nenhum item encontrado para esta UF/Mês." : "Digite para buscar."}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EditarComposicaoDialog({ row, onClose, onSaved }: { row: any | null; onClose: () => void; onSaved: () => void }) {
  const [descricao, setDescricao] = useState("");
  const [unidade, setUnidade] = useState("");
  const [lines, setLines] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerIndex, setPickerIndex] = useState<number | null>(null);
  useEffect(() => {
    if (!row) return;
    setDescricao(row.descricao ?? ""); setUnidade(row.unidade ?? ""); setLoading(true);
    (async () => {
      const { data } = await (supabase as any).from("catalogo_composicao_itens")
        .select("codigo_item,tipo_item,coeficiente,fonte_item,cotacao_id")
        .eq("fonte", PROPRIA).eq("codigo_composicao", row.codigo);
      const enriched = await Promise.all((data ?? []).map(async (x: any) => {
        if (x.cotacao_id || String(x.fonte_item).toUpperCase() === "COTAÇÃO" || String(x.tipo_item).toUpperCase() === "COTACAO") {
          const { data: quote } = await (supabase as any).from("cotacoes_empresa")
            .select("descricao,unidade,tipo_item")
            .eq("id", x.cotacao_id)
            .maybeSingle();
          return { ...x, fonte_item: "COTAÇÃO", tipo_item: quoteTipo(quote?.tipo_item ?? x.tipo_item), descricao: quote?.descricao ?? x.codigo_item, unidade: quote?.unidade ?? "", coeficiente: String(x.coeficiente ?? 0) };
        }
        const table = x.tipo_item === "COMPOSICAO" ? "catalogo_composicoes" : "catalogo_insumos";
        const codeVariants = Array.from(new Set([String(x.codigo_item), String(x.codigo_item).padStart(8, "0")]));
        let fonte = String(x.fonte_item || "");
        if (!fonte && x.tipo_item === "INSUMO") {
          const { data: prices } = await (supabase as any).from("precos_historicos_insumos")
            .select("fonte").in("codigo_insumo", codeVariants).order("mes_ref", { ascending: false }).limit(1);
          fonte = prices?.[0]?.fonte ?? "";
        }
        if (!fonte) {
          const { data: sources } = await (supabase as any).from(table).select("fonte")
            .in("codigo", codeVariants).neq("fonte", PROPRIA).limit(1);
          fonte = sources?.[0]?.fonte ?? PROPRIA;
        }
        const { data: meta } = await (supabase as any).from(table).select("descricao,unidade")
          .eq("fonte", fonte).in("codigo", codeVariants).limit(1).maybeSingle();
        return { ...x, fonte_item: fonte, descricao: meta?.descricao ?? "", unidade: meta?.unidade ?? "", coeficiente: String(x.coeficiente ?? 0) };
      }));
      setLines(enriched);
      setLoading(false);
    })();
  }, [row]);
  const save = async () => {
    if (!row || !descricao.trim()) return toast.error("Descrição obrigatória");
    const invalid = lines.some(l => !String(l.codigo_item ?? "").trim() || !String(l.fonte_item ?? "").trim() || !["INSUMO", "COMPOSICAO"].includes(String(l.tipo_item).toUpperCase()) || (String(l.fonte_item).toUpperCase() === "COTAÇÃO" && !String(l.cotacao_id ?? "").trim()));
    if (invalid) return toast.error("Preencha fonte, tipo e código de todos os subitens");
    const { error } = await (supabase as any).rpc("salvar_composicao_propria", {
      payload: { codigo: row.codigo, descricao: descricao.trim(), unidade: unidade.trim() || null },
      itens: lines.map(l => ({
        fonte_item: l.fonte_item, tipo_item: String(l.tipo_item).toUpperCase(),
        codigo_item: String(l.codigo_item).trim(), cotacao_id: l.cotacao_id || null, coeficiente: Number(String(l.coeficiente).replace(",", ".")) || 0,
      })),
    });
    if (error) return toast.error(`Erro ao salvar composição: ${error.message}`);
    toast.success("Composição atualizada"); onSaved();
  };
  const addBlank = () => setLines(prev => [...prev, { fonte_item: "", tipo_item: "INSUMO", codigo_item: "", coeficiente: "1" }]);
  const addPicked = (item: PickedItem) => {
    const next = { fonte_item: item.fonte, tipo_item: item.tipo, cotacao_id: item.cotacao_id || null, codigo_item: item.codigo, descricao: item.descricao ?? "", unidade: item.unidade ?? "", coeficiente: "1" };
    setLines(prev => pickerIndex === null ? [...prev, next] : prev.map((line, index) => index === pickerIndex ? { ...line, ...next } : line));
    setPickerIndex(null);
  };
  return <Dialog open={!!row} onOpenChange={(open)=>{ if (!open) onClose(); }}>
    <DialogContent className="max-w-4xl">
      <DialogHeader><DialogTitle>Editar composição própria</DialogTitle></DialogHeader>
      {row && <p className="text-sm text-muted-foreground">{row.codigo} · {row.fonte}</p>}
      <div className="grid grid-cols-3 gap-3"><div className="col-span-2"><Label>Descrição</Label><Input value={descricao} onChange={e=>setDescricao(e.target.value)} /></div><div><Label>Unidade</Label><Input value={unidade} onChange={e=>setUnidade(e.target.value)} /></div></div>
      <div className="flex gap-2 justify-end"><Button type="button" size="sm" variant="secondary" onClick={()=>{setPickerIndex(null);setPickerOpen(true);}}><Plus className="size-3 mr-1"/>Adicionar do banco</Button><Button type="button" size="sm" variant="outline" onClick={addBlank}><Plus className="size-3 mr-1"/>Adicionar linha</Button></div>
      <div className="rounded border max-h-72 overflow-auto"><table className="budget-table"><thead><tr><th>Fonte</th><th>Tipo</th><th>Código</th><th>Descrição</th><th>Un.</th><th>Coeficiente</th><th></th></tr></thead><tbody>{lines.map((l,i)=><tr key={`${l.codigo_item}-${i}`}>
        <td><Input className="h-8 w-28" value={l.fonte_item ?? ""} onChange={e=>setLines(prev=>prev.map((x,j)=>j===i?{...x,fonte_item:e.target.value}:x))}/></td>
        <td><Select value={String(l.tipo_item).toUpperCase()} onValueChange={v=>setLines(prev=>prev.map((x,j)=>j===i?{...x,tipo_item:v}:x))}><SelectTrigger className="h-8 w-32"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="INSUMO">INSUMO</SelectItem><SelectItem value="COMPOSICAO">COMPOSIÇÃO</SelectItem></SelectContent></Select></td>
        <td><div className="flex gap-1"><Input className="h-8 w-32" value={l.codigo_item ?? ""} onChange={e=>setLines(prev=>prev.map((x,j)=>j===i?{...x,codigo_item:e.target.value,descricao:"",unidade:""}:x))}/><Button type="button" variant="outline" size="icon" className="size-8" title="Pesquisar código no banco" onClick={()=>{setPickerIndex(i);setPickerOpen(true);}}><Search className="size-3"/></Button></div></td>
        <td className="min-w-64 text-xs">{l.descricao || <span className="text-muted-foreground">Descrição não encontrada</span>}</td>
        <td>{l.unidade || "—"}</td>
        <td><Input className="h-8 w-28 text-right" value={l.coeficiente} onChange={e=>setLines(prev=>prev.map((x,j)=>j===i?{...x,coeficiente:e.target.value}:x))}/></td>
        <td><button type="button" className="text-destructive" title="Excluir subitem" onClick={()=>setLines(prev=>prev.filter((_,j)=>j!==i))}><Trash2 className="size-4"/></button></td>
      </tr>)}{!loading && !lines.length && <tr><td colSpan={7} className="p-4 text-center text-sm text-muted-foreground">Nenhum subitem encontrado.</td></tr>}</tbody></table></div>
      <DialogFooter><Button onClick={save} disabled={loading}>Salvar alterações</Button></DialogFooter>
      <ItemPickerDialog open={pickerOpen} setOpen={setPickerOpen} uf="" mes_ref="" onPick={addPicked} />
    </DialogContent>
  </Dialog>;
}

/* ---------- NOVA COMPOSIÇÃO (somente itens do banco, totais automáticos) ---------- */
type CpuLine = PickedItem & { coeficiente: string };

function NovaComposicaoDialog({ open, setOpen, onCreated }: { open: boolean; setOpen: (v: boolean)=>void; onCreated: () => void }) {
  const [f, setF] = useState({ codigo: "", descricao: "", unidade: "un", uf: "", mes_ref: "" });
  const [lines, setLines] = useState<CpuLine[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);

  const reset = () => { setF({ codigo: "", descricao: "", unidade: "un", uf: "", mes_ref: "" }); setLines([]); };
  const totalDeson = lines.reduce((acc, l) => acc + (Number(l.coeficiente.replace(",", ".")) || 0) * (l.preco_desonerado || 0), 0);
  const totalNaoDeson = lines.reduce((acc, l) => acc + (Number(l.coeficiente.replace(",", ".")) || 0) * (l.preco_nao_desonerado || 0), 0);

  const onPick = (item: PickedItem) => {
    if (lines.some(l => l.codigo === item.codigo && l.tipo === item.tipo && l.fonte === item.fonte)) {
      return toast.error("Item já adicionado");
    }
    setLines(prev => [...prev, { ...item, coeficiente: "1" }]);
  };

  const submit = async () => {
    if (!f.codigo.trim() || !f.descricao.trim()) return toast.error("Código e descrição obrigatórios");
    if (lines.length === 0) return toast.error("Adicione pelo menos 1 item à CPU (a partir do banco)");

    const { error } = await (supabase as any).rpc("salvar_composicao_propria", {
      payload: { codigo: f.codigo.trim(), descricao: f.descricao.trim(), unidade: f.unidade.trim() || null },
      itens: lines.map(l => ({
        fonte_item: l.fonte, tipo_item: l.tipo, codigo_item: l.codigo, cotacao_id: l.cotacao_id || null,
        coeficiente: Number(l.coeficiente.replace(",", ".")) || 0,
      })),
    });
    if (error) return toast.error(`Erro ao criar composição: ${error.message}`);

    toast.success("Composição criada na base própria");
    reset(); setOpen(false); onCreated();
  };

  return (
    <Dialog open={open} onOpenChange={(o)=>{ setOpen(o); if (!o) reset(); }}>
      <DialogContent className="max-w-4xl">
        <DialogHeader><DialogTitle>Nova composição (fonte PRÓPRIA)</DialogTitle></DialogHeader>
        <div className="grid grid-cols-3 gap-3">
          <div><Label>Código</Label><Input value={f.codigo} onChange={(e)=>setF({...f, codigo: e.target.value})} placeholder="Ex.: PROP-001" /></div>
          <div className="col-span-2"><Label>Descrição</Label><Input value={f.descricao} onChange={(e)=>setF({...f, descricao: e.target.value})} /></div>
          <div><Label>Unidade</Label><Input value={f.unidade} onChange={(e)=>setF({...f, unidade: e.target.value})} /></div>
          <div><Label>UF (data-base)</Label>
            <Select value={f.uf || "__none"} onValueChange={(v)=>setF({...f, uf: v === "__none" ? "" : v})}>
              <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none">—</SelectItem>
                {UFS.map(u => <SelectItem key={u} value={u}>{u}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Mês de Referência</Label><Input type="month" value={f.mes_ref} onChange={(e)=>setF({...f, mes_ref: e.target.value})} /></div>
          <div><Label>Custo Desonerado (R$)</Label><Input readOnly className="bg-muted" value={fmtBRL(totalDeson)} /></div>
          <div><Label>Custo Não Desonerado (R$)</Label><Input readOnly className="bg-muted" value={fmtBRL(totalNaoDeson)} /></div>
        </div>

        <div className="mt-4">
          <div className="flex items-center justify-between mb-2">
            <Label className="text-sm font-semibold">Composição de Preço Unitário</Label>
            <Button size="sm" variant="secondary" onClick={()=>setPickerOpen(true)}><Plus className="size-3 mr-1" />Adicionar item do banco</Button>
          </div>
          <div className="rounded border overflow-x-auto max-h-72 overflow-y-auto">
            <table className="budget-table">
              <thead><tr>
                <th style={{width:110}}>Fonte</th><th style={{width:110}}>Tipo</th><th style={{width:120}}>Código</th><th>Descrição</th>
                <th style={{width:80}}>Un.</th>
                <th className="num" style={{width:110}}>Coef.</th>
                <th className="num" style={{width:110}}>Pr. Deson.</th>
                <th className="num" style={{width:110}}>Pr. N/Deson.</th>
                <th style={{width:40}}></th>
              </tr></thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={`${l.tipo}-${l.codigo}`}>
                    <td>{l.fonte || "—"}</td><td>{l.tipo === "COMPOSICAO" ? "Composição" : "Insumo"}</td>
                    <td>{l.codigo}</td>
                    <td>{l.descricao}</td>
                    <td>{l.unidade ?? "—"}</td>
                    <td><Input className="h-8 text-right" value={l.coeficiente} onChange={(e)=>setLines(prev => prev.map((p,j)=> j===i ? {...p, coeficiente: e.target.value} : p))} /></td>
                    <td className="num">{fmtBRL(l.preco_desonerado)}</td>
                    <td className="num">{fmtBRL(l.preco_nao_desonerado)}</td>
                    <td><button className="text-destructive" onClick={()=>setLines(prev => prev.filter((_,j)=>j!==i))}><Trash2 className="size-4"/></button></td>
                  </tr>
                ))}
                {lines.length === 0 && (
                  <tr><td colSpan={9} className="text-center text-muted-foreground py-4 text-xs italic">
                    Nenhum item adicionado. Use "Adicionar item do banco" para incluir insumos ou composições já cadastrados.
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground mt-2">Os preços são extraídos do banco conforme UF e Mês de Referência informados acima. Apenas o coeficiente é editável.</p>
        </div>

        <DialogFooter><Button onClick={submit}>Criar composição</Button></DialogFooter>

        <ItemPickerDialog open={pickerOpen} setOpen={setPickerOpen} uf={f.uf} mes_ref={f.mes_ref} onPick={onPick} />
      </DialogContent>
    </Dialog>
  );
}

/* ---------- NOVO INSUMO ---------- */
function NovoInsumoDialog({ open, setOpen, onCreated }: { open: boolean; setOpen: (v: boolean)=>void; onCreated: () => void }) {
  const [f, setF] = useState({ codigo: "", descricao: "", unidade: "un", origem: "", uf: "", mes_ref: "", preco_desonerado: "0", preco_nao_desonerado: "0" });
  const reset = () => setF({ codigo: "", descricao: "", unidade: "un", origem: "", uf: "", mes_ref: "", preco_desonerado: "0", preco_nao_desonerado: "0" });
  const submit = async () => {
    if (!f.codigo.trim() || !f.descricao.trim()) return toast.error("Código e descrição obrigatórios");
    const { error } = await (supabase as any).from("base_propria_insumos").insert({
      fonte: PROPRIA, codigo: f.codigo.trim(), descricao: f.descricao.trim(), unidade: f.unidade.trim() || null,
      origem: f.origem.trim() || null, uf: f.uf || null, mes_ref: f.mes_ref || null,
      preco_desonerado: Number(f.preco_desonerado.replace(",", ".")) || 0,
      preco_nao_desonerado: Number(f.preco_nao_desonerado.replace(",", ".")) || 0,
    });
    if (error) return toast.error(error.message);
    toast.success("Insumo criado"); reset(); setOpen(false); onCreated();
  };
  return (
    <Dialog open={open} onOpenChange={(o)=>{ setOpen(o); if (!o) reset(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>Novo insumo (fonte PRÓPRIA)</DialogTitle></DialogHeader>
        <div className="grid grid-cols-3 gap-3">
          <div><Label>Código</Label><Input value={f.codigo} onChange={(e)=>setF({...f, codigo: e.target.value})} /></div>
          <div className="col-span-2"><Label>Descrição</Label><Input value={f.descricao} onChange={(e)=>setF({...f, descricao: e.target.value})} /></div>
          <div><Label>Unidade</Label><Input value={f.unidade} onChange={(e)=>setF({...f, unidade: e.target.value})} /></div>
          <div><Label>Origem</Label><Input value={f.origem} onChange={(e)=>setF({...f, origem: e.target.value})} /></div>
          <div><Label>UF</Label>
            <Select value={f.uf || "__none"} onValueChange={(v)=>setF({...f, uf: v === "__none" ? "" : v})}>
              <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none">—</SelectItem>
                {UFS.map(u => <SelectItem key={u} value={u}>{u}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Mês de Referência</Label><Input type="month" value={f.mes_ref} onChange={(e)=>setF({...f, mes_ref: e.target.value})} /></div>
          <div><Label>Preço Desonerado (R$)</Label><Input value={f.preco_desonerado} onChange={(e)=>setF({...f, preco_desonerado: e.target.value})} /></div>
          <div><Label>Preço Não Desonerado (R$)</Label><Input value={f.preco_nao_desonerado} onChange={(e)=>setF({...f, preco_nao_desonerado: e.target.value})} /></div>
        </div>
        <DialogFooter><Button onClick={submit}>Criar insumo</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------- CONFIRM DELETE ---------- */
function ConfirmDeleteDialog({ open, title, message, onCancel, onConfirm }: { open: boolean; title: string; message: string; onCancel: () => void; onConfirm: () => void }) {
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
