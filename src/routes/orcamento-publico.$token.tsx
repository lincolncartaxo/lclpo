import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FileDown, Printer, ShieldCheck } from "lucide-react";
import { budgetItemTotal } from "@/lib/budget-calculations";

export const Route = createFileRoute("/orcamento-publico/$token")({
  head: () => ({ meta: [{ name: "robots", content: "noindex,nofollow" }, { title: "Visualização pública — LclPlan" }] }),
  component: PublicBudget,
});

type PublicPayload = { orcamento: any; itens: any[]; bdis: any[]; cronograma: any[] };
const money = (v: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(v) || 0);
const number = (v: number) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(Number(v) || 0);
const pct = (v: number) => `${number(v)}%`;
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
  const subtotal = rows.reduce((sum, row) => sum + (Number(row.quantidade) || 0) * (Number(row.preco_unitario) || 0), 0);
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const [tab, setTab] = useState("planilha");

  const exportXlsx = async () => {
    const XLSX = await import("xlsx-js-style");
    const data = [["PLANILHA ORÇAMENTÁRIA"], ["Orçamento", orc.nome], ["Objeto", orc.objeto || ""], [], ["Item", "Fonte/Código", "Descrição", "Unidade", "Quantidade", "Preço unitário s/ BDI", "BDI", "Total c/ BDI"], ...rows.map((r: any) => [r.item || "", itemLabel(r), r.descricao, r.unidade || "", r.quantidade, r.preco_unitario, r.bdi, r.total]), [], ["TOTAL GERAL", total]];
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), "Orçamento");
    XLSX.writeFile(wb, `${orc.nome || "orcamento"}-publico.xlsx`);
  };
  const abc = useMemo(() => { const sorted = [...rows].sort((a, b) => b.total - a.total); let acc = 0; return sorted.map((row: any) => { const weight = total ? row.total / total * 100 : 0; acc += weight; return { ...row, weight, acc, group: acc <= 80 ? "A" : acc <= 95 ? "B" : "C" }; }); }, [rows, total]);
  const stages = Array.from(new Set([...(cronograma ?? []).map((r: any) => r.etapa), ...rows.map((r: any) => r.etapa)].filter(Boolean)));
  const months = Math.max(Number(orc.cronograma_meses) || 0, ...(cronograma ?? []).map((r: any) => Number(r.mes) || 0));
  const cp = Math.min(100, Math.max(0, Number(orc.contrapartida_pct) || 0));

  return <div className="min-h-screen bg-muted/20 print:bg-white">
    <header className="sticky top-0 z-10 border-b bg-background/95 backdrop-blur print:static"><div className="mx-auto flex max-w-7xl items-center gap-4 px-4 py-3"><div className="flex-1"><div className="text-xs text-muted-foreground">LclPlan · visualização pública</div><h1 className="font-semibold">{orc.nome}</h1><p className="text-xs text-muted-foreground">{orc.municipio || ""}{orc.uf ? ` — ${orc.uf}` : ""} {orc.orgao ? `· ${orc.orgao}` : ""}</p></div><Button variant="outline" size="sm" onClick={() => window.print()}><Printer className="mr-2 size-4" />PDF / Imprimir</Button><Button variant="outline" size="sm" onClick={() => void exportXlsx()}><FileDown className="mr-2 size-4" />Excel</Button></div></header>
    <main className="mx-auto max-w-7xl p-4 md:p-6"><div className="mb-4 flex items-center gap-2 rounded-md border bg-background p-3 text-xs text-muted-foreground"><ShieldCheck className="size-4 text-primary" />Este orçamento foi compartilhado em modo somente leitura. Nenhuma alteração pode ser feita por este link.</div>
      <Tabs value={tab} onValueChange={setTab}><TabsList className="flex h-auto flex-wrap"><TabsTrigger value="planilha">Planilha</TabsTrigger><TabsTrigger value="memoria">Memória de cálculo</TabsTrigger><TabsTrigger value="cronograma">Cronograma</TabsTrigger><TabsTrigger value="qci">QCI</TabsTrigger><TabsTrigger value="abc">Curva ABC</TabsTrigger></TabsList>
        <TabsContent value="planilha"><Section title="Planilha orçamentária"><div className="overflow-x-auto"><table className="w-full min-w-[900px] text-sm"><thead><tr><Th>Item</Th><Th>Fonte / código</Th><Th>Descrição</Th><Th>Und.</Th><Th right>Qtd.</Th><Th right>Preço s/ BDI</Th><Th right>BDI</Th><Th right>Total c/ BDI</Th></tr></thead><tbody>{rows.map((r: any, i: number) => <tr key={i} className="border-b"><td>{r.item || i + 1}</td><td>{itemLabel(r)}</td><td>{r.descricao}</td><td>{r.unidade || "—"}</td><td className="text-right">{number(r.quantidade)}</td><td className="text-right">{money(r.preco_unitario)}</td><td className="text-right">{pct(r.bdi)}</td><td className="text-right font-medium">{money(r.total)}</td></tr>)}</tbody><tfoot><tr className="font-bold"><td colSpan={7}>TOTAL GERAL</td><td className="text-right">{money(total)}</td></tr></tfoot></table></div></Section></TabsContent>
        <TabsContent value="memoria"><Section title="Memória de cálculo"><div className="space-y-3">{rows.map((r: any, i: number) => <div key={i} className="rounded-md border bg-background p-3"><div className="font-medium">{r.item || i + 1} — {r.descricao}</div><div className="mt-1 text-sm text-muted-foreground">{r.memoria ? formatMemory(r.memoria) : `Quantidade: ${number(r.quantidade)} ${r.unidade || ""}`}</div><div className="mt-1 text-sm font-medium">Total: {money(r.total)}</div></div>)}</div></Section></TabsContent>
        <TabsContent value="cronograma"><Section title="Cronograma físico-financeiro"><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><Th>Etapa</Th>{Array.from({ length: months }, (_, i) => <Th key={i} right>M{i + 1}</Th>)}</tr></thead><tbody>{stages.map((stage, i) => <tr className="border-b" key={i}><td>{stage}</td>{Array.from({ length: months }, (_, m) => <td className="text-right" key={m}>{pct(Number((cronograma ?? []).find((r: any) => r.etapa === stage && Number(r.mes) === m + 1)?.percentual) || 0)}</td>)}</tr>)}</tbody></table></div></Section></TabsContent>
        <TabsContent value="qci"><Section title="Quadro de composição do investimento"><table className="w-full max-w-3xl text-sm"><thead><tr><Th>Descrição</Th><Th right>Repasse</Th><Th right>Contrapartida</Th><Th right>Total</Th></tr></thead><tbody><tr className="border-b"><td>Subtotal</td><td className="text-right">{money(subtotal * (1 - cp / 100))}</td><td className="text-right">{money(subtotal * cp / 100)}</td><td className="text-right">{money(subtotal)}</td></tr><tr className="border-b"><td>BDI</td><td className="text-right">{money((total - subtotal) * (1 - cp / 100))}</td><td className="text-right">{money((total - subtotal) * cp / 100)}</td><td className="text-right">{money(total - subtotal)}</td></tr><tr className="font-bold"><td>TOTAL GERAL</td><td className="text-right">{money(total * (1 - cp / 100))}</td><td className="text-right">{money(total * cp / 100)}</td><td className="text-right">{money(total)}</td></tr></tbody></table><p className="mt-3 text-xs text-muted-foreground">Contrapartida: {pct(cp)} · Repasse: {pct(100 - cp)}</p></Section></TabsContent>
        <TabsContent value="abc"><Section title="Curva ABC"><table className="w-full text-sm"><thead><tr><Th>Grupo</Th><Th>Item</Th><Th>Descrição</Th><Th right>Total</Th><Th right>Peso</Th><Th right>Acumulado</Th></tr></thead><tbody>{abc.map((r: any, i: number) => <tr className="border-b" key={i}><td><span className={`inline-flex rounded px-2 py-0.5 text-xs font-bold ${r.group === "A" ? "bg-red-100 text-red-700" : r.group === "B" ? "bg-amber-100 text-amber-700" : "bg-green-100 text-green-700"}`}>{r.group}</span></td><td>{itemLabel(r)}</td><td>{r.descricao}</td><td className="text-right">{money(r.total)}</td><td className="text-right">{pct(r.weight)}</td><td className="text-right">{pct(r.acc)}</td></tr>)}</tbody><tfoot><tr className="font-bold"><td colSpan={3}>TOTAL</td><td className="text-right">{money(total)}</td><td colSpan={2}></td></tr></tfoot></table></Section></TabsContent>
      </Tabs>
    </main><footer className="mx-auto max-w-7xl px-6 pb-8 text-xs text-muted-foreground print:hidden">Documento compartilhado pelo LclPlan em modo somente leitura.</footer>
  </div>;
}

function Section({ title, children }: { title: string; children: ReactNode }) { return <section className="mt-4 rounded-lg border bg-background p-4 shadow-sm"><h2 className="mb-4 text-lg font-semibold">{title}</h2>{children}</section>; }
function Th({ children, right = false }: { children: ReactNode; right?: boolean }) { return <th className={`border-b bg-muted/50 px-2 py-2 text-left font-semibold ${right ? "text-right" : ""}`}>{children}</th>; }
function formatMemory(memory: any) { if (Array.isArray(memory)) return memory.map((row: any) => typeof row === "object" ? Object.values(row).filter(Boolean).join(" · ") : String(row)).join(" → "); return typeof memory === "object" ? Object.values(memory).filter(Boolean).join(" · ") : String(memory); }
