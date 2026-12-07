import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FileDown, Printer, ShieldCheck } from "lucide-react";
import { budgetItemTotal } from "@/lib/budget-calculations";

export const Route = createFileRoute("/orcamento-publico/$token")({
  head: () => ({ meta: [
    { name: "robots", content: "noindex,nofollow" },
    { name: "referrer", content: "no-referrer" },
    { title: "Visualização pública — LclPlan" },
  ] }),
  component: PublicBudget,
});

type PublicPayload = { orcamento: any; itens: any[]; bdis: any[]; cronograma: any[] };
const money = (v: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(v) || 0);
const number = (v: number) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(Number(v) || 0);
const pct = (v: number) => `${number(v)}%`;
const bdiPct = (v: number) => pct((Number(v) || 0) * 100);
const storedPct = (v: number) => { const n = Number(v) || 0; return Math.abs(n) <= 1 ? n * 100 : n; };
const codePrefix = (value: unknown) => { const m = String(value || "").trim().match(/^([0-9]+(?:\.[0-9]+)*)/); return m?.[1] || ""; };
const compareCode = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
const itemLabel = (i: any) => [i.fonte, i.codigo].filter(Boolean).join(" - ") || "—";

function PublicBudget() {
  const { token } = Route.useParams();
  const [payload, setPayload] = useState<PublicPayload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let mounted = true;
    (async () => {
      const { data, error: rpcError } = await (supabase as any).rpc("obter_orcamento_publico", { p_token: token });
      if (!mounted) return;
      if (rpcError || !data) setError("Este link é inválido, foi revogado ou expirou.");
      else setPayload(data as PublicPayload);
      setLoading(false);
    })();
    return () => { mounted = false; };
  }, [token]);
  if (loading) return <main className="min-h-screen grid place-items-center text-muted-foreground">Carregando orçamento…</main>;
  if (error || !payload) return <main className="min-h-screen grid place-items-center p-6"><div className="max-w-md rounded-lg border p-8 text-center"><h1 className="text-xl font-semibold">Link indisponível</h1><p className="mt-2 text-sm text-muted-foreground">{error}</p></div></main>;
  return <Viewer payload={payload} />;
}

function Viewer({ payload }: { payload: PublicPayload }) {
  const { orcamento: orc, itens, bdis, cronograma } = payload;
  const bdiById = useMemo(() => new Map((bdis ?? []).map((b: any) => [b.id, Number(b.bdi_pct) || 0])), [bdis]);
  const rows = useMemo(() => (itens ?? []).map((item: any) => {
    const bdi = bdiById.get(item.bdi_id) ?? (Number(orc.bdi_pct) || 0);
    return { ...item, bdi, total: budgetItemTotal(Number(item.quantidade) || 0, Number(item.preco_unitario) || 0, bdi) };
  }), [bdiById, itens, orc.bdi_pct]);
  const stages = useMemo(() => {
    const values = [...(cronograma ?? []).map((r: any) => String(r.etapa || "").trim()), ...rows.map((r: any) => String(r.etapa || "").trim())].filter(Boolean);
    return Array.from(new Set(values)).sort(compareCode);
  }, [cronograma, rows]);
  const groupedRows = useMemo(() => {
    const stageFor = (row: any) => {
      if (row.etapa && stages.includes(String(row.etapa))) return String(row.etapa);
      const prefix = codePrefix(row.item);
      const candidate = stages.filter((stage) => { const stagePrefix = codePrefix(stage); return stagePrefix && (prefix === stagePrefix || prefix.startsWith(`${stagePrefix}.`)); }).sort((a, b) => codePrefix(b).length - codePrefix(a).length)[0];
      return candidate || "Sem etapa";
    };
    const map = new Map<string, any[]>();
    rows.forEach((row: any) => { const stage = stageFor(row); map.set(stage, [...(map.get(stage) || []), row]); });
    return Array.from(map.entries()).sort(([a], [b]) => compareCode(a, b));
  }, [rows, stages]);
  const subtotal = rows.reduce((sum, row) => sum + (Number(row.quantidade) || 0) * (Number(row.preco_unitario) || 0), 0);
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const [tab, setTab] = useState("planilha");
  const months = Math.max(Number(orc.cronograma_meses) || 0, ...(cronograma ?? []).map((r: any) => Number(r.mes) || 0));
  const cp = Math.min(100, Math.max(0, Number(orc.contrapartida_pct) || 0));
  const abc = useMemo(() => { const sorted = [...rows].sort((a, b) => b.total - a.total); let acc = 0; return sorted.map((row: any, index) => { const weight = total ? row.total / total * 100 : 0; acc += weight; return { ...row, position: index + 1, weight, acc, group: acc <= 80 ? "A" : acc <= 95 ? "B" : "C" }; }); }, [rows, total]);
  const stageTotals = useMemo(() => new Map(groupedRows.map(([stage, stageRows]) => [stage, stageRows.reduce((sum, row) => sum + row.total, 0)])), [groupedRows]);
  const monthlyValues = Array.from({ length: months }, (_, monthIndex) => stages.reduce((sum, stage) => sum + (stageTotals.get(stage) || 0) * storedPct((cronograma ?? []).find((r: any) => r.etapa === stage && Number(r.mes) === monthIndex + 1)?.percentual) / 100, 0));
  const accumulatedValues = monthlyValues.reduce<number[]>((acc, value, index) => [...acc, value + (acc[index - 1] || 0)], []);

  const exportXlsx = async () => {
    const XLSX = await import("xlsx-js-style");
    const data: (string | number)[][] = [["RELATÓRIO PÚBLICO — ORÇAMENTO"], ["Orçamento", orc.nome], ["Objeto", orc.objeto || ""], ["Município/UF", `${orc.municipio || ""} ${orc.uf || ""}`], [], ["PLANILHA ORÇAMENTÁRIA"], ["Etapa", "Item", "Fonte/Código", "Descrição", "Unidade", "Quantidade", "Preço s/ BDI", "BDI", "Total c/ BDI"]];
    groupedRows.forEach(([stage, stageRows]) => { data.push([stage, "", "", "", "", "", "", "", ""]); stageRows.forEach((r: any) => data.push([stage, r.item || "", itemLabel(r), r.descricao, r.unidade || "", r.quantidade, r.preco_unitario, Number(r.bdi) * 100, r.total])); });
    data.push([], ["TOTAL GERAL", total], [], ["CURVA ABC"], ["Grupo", "Item", "Fonte/Código", "Descrição", "Total", "Peso", "Acumulado"], ...abc.map((r: any) => [r.group, r.item || "", itemLabel(r), r.descricao, r.total, r.weight, r.acc]), [], ["CRONOGRAMA"], ["Etapa", ...Array.from({ length: months }, (_, i) => `M${i + 1}`), "Total período", "Total acumulado"], ...stages.map((stage) => [stage, ...Array.from({ length: months }, (_, m) => storedPct((cronograma ?? []).find((r: any) => r.etapa === stage && Number(r.mes) === m + 1)?.percentual)), "", ""]), ["TOTAL PERÍODO", ...monthlyValues, monthlyValues.reduce((a, b) => a + b, 0), ""], ["TOTAL ACUMULADO", ...accumulatedValues, "", accumulatedValues.at(-1) || 0]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), "Relatório"); XLSX.writeFile(wb, `${orc.nome || "orcamento"}-relatorio-publico.xlsx`);
  };

  return <div className="min-h-screen bg-muted/20 print:bg-white">
    <style>{`
      .public-report-table { border-collapse: separate; border-spacing: 0; font-variant-numeric: tabular-nums; }
      .public-report-table th, .public-report-table td { padding: 0.6rem 0.85rem; vertical-align: middle; }
      .public-report-table th.text-right, .public-report-table td.text-right { min-width: 6.25rem; white-space: nowrap; }
      .public-report-table th.text-center, .public-report-table td.text-center { min-width: 4.25rem; white-space: nowrap; }
      .public-report-table th { white-space: nowrap; }
      @media print { .public-report-table th, .public-report-table td { padding: 0.42rem 0.55rem; } }
    `}</style>
    <header className="sticky top-0 z-10 border-b bg-background/95 backdrop-blur print:static"><div className="mx-auto flex max-w-7xl items-center gap-4 px-4 py-3"><div className="flex-1"><div className="text-xs text-muted-foreground">LclPlan · visualização pública</div><h1 className="font-semibold">{orc.nome}</h1><p className="text-xs text-muted-foreground">{orc.municipio || ""}{orc.uf ? ` — ${orc.uf}` : ""} {orc.orgao ? `· ${orc.orgao}` : ""}</p></div><Button variant="outline" size="sm" onClick={() => window.print()}><Printer className="mr-2 size-4" />PDF / Imprimir</Button><Button variant="outline" size="sm" onClick={() => void exportXlsx()}><FileDown className="mr-2 size-4" />Excel</Button></div></header>
    <main className="mx-auto max-w-7xl p-4 md:p-6"><div className="mb-4 flex items-center gap-2 rounded-md border bg-background p-3 text-xs text-muted-foreground print:hidden"><ShieldCheck className="size-4 text-primary" />Este orçamento foi compartilhado em modo somente leitura. Nenhuma alteração pode ser feita por este link.</div>
      <Tabs value={tab} onValueChange={setTab}><TabsList className="flex h-auto flex-wrap print:hidden"><TabsTrigger value="planilha">Planilha</TabsTrigger><TabsTrigger value="memoria">Memória de cálculo</TabsTrigger><TabsTrigger value="cronograma">Cronograma</TabsTrigger><TabsTrigger value="qci">QCI</TabsTrigger><TabsTrigger value="abc">Curva ABC</TabsTrigger><TabsTrigger value="relatorio">Relatório completo</TabsTrigger></TabsList>
        <TabsContent value="planilha"><Planilha groupedRows={groupedRows} total={total} /></TabsContent>
        <TabsContent value="memoria"><Memoria groupedRows={groupedRows} /></TabsContent>
        <TabsContent value="cronograma"><Cronograma stages={stages} months={months} cronograma={cronograma} stageTotals={stageTotals} monthlyValues={monthlyValues} accumulatedValues={accumulatedValues} /></TabsContent>
        <TabsContent value="qci"><Qci subtotal={subtotal} total={total} cp={cp} groupedRows={groupedRows} /></TabsContent>
        <TabsContent value="abc"><Abc abc={abc} total={total} /></TabsContent>
        <TabsContent value="relatorio"><div className="space-y-6"><Capa orc={orc} subtotal={subtotal} total={total} /><Planilha groupedRows={groupedRows} total={total} /><Memoria groupedRows={groupedRows} /><Cronograma stages={stages} months={months} cronograma={cronograma} stageTotals={stageTotals} monthlyValues={monthlyValues} accumulatedValues={accumulatedValues} /><Qci subtotal={subtotal} total={total} cp={cp} groupedRows={groupedRows} /><Abc abc={abc} total={total} /></div></TabsContent>
      </Tabs>
    </main><footer className="mx-auto max-w-7xl px-6 pb-8 text-xs text-muted-foreground print:hidden">Documento compartilhado pelo LclPlan em modo somente leitura.</footer>
  </div>;
}

function Capa({ orc, subtotal, total }: any) { return <Section title="Dados gerais"><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm"><Info label="Orçamento" value={orc.nome} /><Info label="Objeto" value={orc.objeto || "—"} /><Info label="Órgão" value={orc.orgao || "—"} /><Info label="Município/UF" value={`${orc.municipio || "—"} ${orc.uf || ""}`} /><Info label="Data-base" value={orc.ref_precos || "—"} /><Info label="Subtotal" value={money(subtotal)} /><Info label="BDI padrão" value={bdiPct(Number(orc.bdi_pct) || 0)} /><Info label="TOTAL c/ BDI" value={money(total)} /></div></Section>; }
function Planilha({ groupedRows, total }: any) { return <Section title="Planilha orçamentária"><div className="overflow-x-auto"><table className="public-report-table w-full min-w-[1000px] text-sm"><thead><tr><Th>Item</Th><Th>Fonte / código</Th><Th>Descrição</Th><Th>Und.</Th><Th right>Qtd.</Th><Th right>Preço s/ BDI</Th><Th right>BDI</Th><Th right>Total c/ BDI</Th></tr></thead><tbody>{groupedRows.map(([stage, stageRows]: [string, any[]]) => <><tr key={`${stage}-header`} className="bg-muted/60 font-semibold"><td colSpan={8}>{stage}</td></tr>{stageRows.map((r: any, i: number) => <tr key={`${stage}-${i}`} className="border-b"><td>{r.item || i + 1}</td><td>{itemLabel(r)}</td><td>{r.descricao}</td><td>{r.unidade || "—"}</td><td className="text-right">{number(r.quantidade)}</td><td className="text-right">{money(r.preco_unitario)}</td><td className="text-right">{bdiPct(r.bdi)}</td><td className="text-right font-medium">{money(r.total)}</td></tr>)}</>)}</tbody><tfoot><tr className="font-bold"><td colSpan={7}>TOTAL GERAL</td><td className="text-right">{money(total)}</td></tr></tfoot></table></div></Section>; }
function Memoria({ groupedRows }: any) {
  return <Section title="Memória de cálculo"><div className="overflow-x-auto"><table className="public-report-table w-full min-w-[1320px] text-sm">
    <thead className="bg-muted/70"><tr><Th rowSpan={2}>ITEM</Th><Th rowSpan={2}>CÓDIGO</Th><Th rowSpan={2}>SERVIÇO</Th><Th rowSpan={2}>DESCRIÇÃO</Th><Th colSpan={7} center>DADOS</Th><Th colSpan={3} center>RESULTADO</Th><Th rowSpan={2} center>UNID.</Th></tr>
      <tr><Th center>VEZ</Th><Th center>X1</Th><Th center>X2</Th><Th center>Y1</Th><Th center>Y2</Th><Th center>Z1</Th><Th center>Z2</Th><Th center>PARCIAL</Th><Th center>TOTAL</Th><Th center>GERAL</Th></tr></thead>
    <tbody>{groupedRows.map(([stage, stageRows]: [string, any[]]) => <>
      <tr key={`${stage}-header`} className="bg-primary/10"><td colSpan={15} className="px-3 py-2 font-semibold text-primary">{stage}</td></tr>
      {stageRows.flatMap((r: any, i: number) => {
        const mems = Array.isArray(r.memoria) && r.memoria.length ? r.memoria : [null];
        const geral = round2(Number(r.quantidade) || 0);
        const serviceRow = <tr key={`${stage}-${i}-service`} className="border-b bg-background">
          <td className="font-mono">{r.item || i + 1}</td><td className="font-mono text-xs">{itemLabel(r)}</td>
          <td className="min-w-[300px] font-medium">{r.descricao}</td><td></td>
          <td colSpan={7}></td><td></td><td></td><td className="text-right font-bold text-blue-700">{number(geral)}</td><td className="text-center">{r.unidade || "—"}</td>
        </tr>;
        const detailRows = mems.map((m: any, j: number) => {
          const partial = m ? round2(dim(m.x1, m.x2) * dim(m.y1, m.y2) * dim(m.z1, m.z2)) : geral;
          const lineTotal = m ? round2(partial * (Number(m.vez) || 0)) : partial;
          return <tr key={`${stage}-${i}-memory-${j}`} className="border-b bg-muted/20">
            <td></td><td></td><td></td><td className="pl-8 italic text-muted-foreground">{m?.descricao || "Quantidade informada na planilha"}</td>
            <td className="text-center">{m ? number(m.vez) : "—"}</td><td className="text-center">{m ? number(m.x1) : "—"}</td><td className="text-center">{m ? number(m.x2) : "—"}</td><td className="text-center">{m ? number(m.y1) : "—"}</td><td className="text-center">{m ? number(m.y2) : "—"}</td><td className="text-center">{m ? number(m.z1) : "—"}</td><td className="text-center">{m ? number(m.z2) : "—"}</td><td className="text-right font-medium text-blue-700">{number(partial)}</td><td className="text-right font-semibold text-blue-700">{number(lineTotal)}</td><td></td><td>{r.unidade || "—"}</td>
          </tr>;
        });
        return [serviceRow, ...detailRows];
      })}
    </>)}</tbody></table></div><p className="mt-3 text-xs text-muted-foreground">Cada serviço aparece uma única vez. As linhas recuadas abaixo dele representam as medições/subitens; o campo GERAL mostra a quantidade total do serviço.</p></Section>;
}

function dim(a: any, b: any) { const x = Number(a) || 0; const y = Number(b) || 0; if (x + y === 0) return 1; return y !== 0 ? (x + y) / 2 : x; }
function round2(v: number) { return Math.round((v + Number.EPSILON) * 100) / 100; }
function Cronograma({ stages, months, cronograma, stageTotals, monthlyValues, accumulatedValues }: any) { return <Section title="Cronograma físico-financeiro"><div className="overflow-x-auto"><table className="public-report-table w-full min-w-[850px] text-sm"><thead><tr><Th>Etapa</Th>{Array.from({ length: months }, (_, i) => <Th key={i} right>M{i + 1}</Th>)}<Th right>Σ</Th></tr></thead><tbody>{stages.map((stage: string) => <tr className="border-b" key={stage}><td className="font-medium">{stage}</td>{Array.from({ length: months }, (_, m) => <td className="text-right" key={m}>{pct(storedPct((cronograma ?? []).find((r: any) => r.etapa === stage && Number(r.mes) === m + 1)?.percentual))}</td>)}<td className="text-right font-medium">{pct(Array.from({ length: months }, (_, m) => storedPct((cronograma ?? []).find((r: any) => r.etapa === stage && Number(r.mes) === m + 1)?.percentual)).reduce((a, b) => a + b, 0))}</td></tr>)}<tr className="bg-primary/10 font-bold"><td>TOTAL PERÍODO</td>{monthlyValues.map((v: number, i: number) => <td className="text-right" key={i}>{money(v)}</td>)}<td className="text-right">{money(monthlyValues.reduce((a: number, b: number) => a + b, 0))}</td></tr><tr className="bg-primary/10 font-bold"><td>TOTAL ACUMULADO</td>{accumulatedValues.map((v: number, i: number) => <td className="text-right" key={i}>{money(v)}</td>)}<td className="text-right">{money(accumulatedValues.at(-1) || 0)}</td></tr></tbody></table></div></Section>; }
function Qci({ subtotal, total, cp, groupedRows }: any) { return <Section title="Quadro de composição do investimento"><div className="overflow-x-auto"><table className="public-report-table w-full min-w-[720px] text-sm"><thead><tr><Th>Etapa</Th><Th right>Repasse</Th><Th right>Contrapartida</Th><Th right>Total</Th><Th right>% obra</Th></tr></thead><tbody>{groupedRows.map(([stage, stageRows]: [string, any[]]) => { const value = stageRows.reduce((sum, row) => sum + row.total, 0); return <tr className="border-b" key={stage}><td>{stage}</td><td className="text-right">{money(value * (1 - cp / 100))}</td><td className="text-right">{money(value * cp / 100)}</td><td className="text-right">{money(value)}</td><td className="text-right">{pct(total ? value / total * 100 : 0)}</td></tr>; })}<tr className="border-b font-semibold"><td>SUBTOTAL</td><td className="text-right">{money(subtotal * (1 - cp / 100))}</td><td className="text-right">{money(subtotal * cp / 100)}</td><td className="text-right">{money(subtotal)}</td><td className="text-right">{pct(subtotal / total * 100)}</td></tr><tr className="border-b"><td>BDI</td><td className="text-right">{money((total - subtotal) * (1 - cp / 100))}</td><td className="text-right">{money((total - subtotal) * cp / 100)}</td><td className="text-right">{money(total - subtotal)}</td><td></td></tr><tr className="font-bold"><td>TOTAL GERAL</td><td className="text-right">{money(total * (1 - cp / 100))}</td><td className="text-right">{money(total * cp / 100)}</td><td className="text-right">{money(total)}</td><td className="text-right">100%</td></tr></tbody></table></div><p className="mt-3 text-xs text-muted-foreground">Contrapartida: {pct(cp)} · Repasse: {pct(100 - cp)}</p></Section>; }
function Abc({ abc, total }: any) { return <Section title="Curva ABC"><div className="mb-3 grid gap-2 text-xs sm:grid-cols-3"><Legend group="A" text="Prioridade alta · até 80%" color="red" /><Legend group="B" text="Prioridade média · até 95%" color="amber" /><Legend group="C" text="Prioridade baixa · acima de 95%" color="green" /></div><div className="overflow-x-auto"><table className="public-report-table w-full min-w-[950px] text-sm"><thead><tr><Th>Item</Th><Th>Grupo</Th><Th>Código</Th><Th>Descrição</Th><Th right>Qtd.</Th><Th right>Total</Th><Th right>Peso</Th><Th right>Acumulado</Th></tr></thead><tbody>{abc.map((r: any) => <tr className="border-b" key={r.id}><td>{r.position}</td><td><span className={`inline-flex rounded border px-2 py-0.5 text-xs font-bold ${r.group === "A" ? "border-red-200 bg-red-50 text-red-700" : r.group === "B" ? "border-amber-200 bg-amber-50 text-amber-700" : "border-emerald-200 bg-emerald-50 text-emerald-700"}`}>{r.group}</span></td><td>{itemLabel(r)}</td><td>{r.descricao}</td><td className="text-right">{number(r.quantidade)}</td><td className="text-right font-medium">{money(r.total)}</td><td className="text-right">{pct(r.weight)}</td><td className="text-right">{pct(r.acc)}</td></tr>)}</tbody><tfoot><tr className="font-bold"><td colSpan={5}>TOTAL GERAL CURVA ABC</td><td className="text-right">{money(total)}</td><td className="text-right">100%</td><td></td></tr></tfoot></table></div></Section>; }
function Legend({ group, text, color }: { group: string; text: string; color: string }) { return <div className={`rounded border px-3 py-2 ${color === "red" ? "border-red-200 bg-red-50 text-red-700" : color === "amber" ? "border-amber-200 bg-amber-50 text-amber-700" : "border-emerald-200 bg-emerald-50 text-emerald-700"}`}><b>{group}</b> — {text}</div>; }
function Section({ title, children }: { title: string; children: ReactNode }) { return <section className="mt-4 rounded-lg border bg-background p-4 shadow-sm"><h2 className="mb-4 text-lg font-semibold">{title}</h2>{children}</section>; }
function Info({ label, value }: { label: string; value: string }) { return <div className="rounded border p-3"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-1 font-medium">{value}</div></div>; }
function Th({ children, right = false, center = false, rowSpan, colSpan }: { children: ReactNode; right?: boolean; center?: boolean; rowSpan?: number; colSpan?: number }) { return <th rowSpan={rowSpan} colSpan={colSpan} className={`border-b bg-muted/50 px-2 py-2 text-left font-semibold ${right ? "text-right" : center ? "text-center" : ""}`}>{children}</th>; }
