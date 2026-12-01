import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Activity, AlertTriangle, ArrowLeft, CheckCircle2, ClipboardCheck, ExternalLink, MapPin, Plus, Search, ShieldAlert, Trash2, Building2, Globe, Instagram, Facebook, MessageCircle, Utensils, Save } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

type Status = "present" | "not_found" | "issue" | "verify";
type CheckKey = "google" | "website" | "instagram" | "facebook" | "whatsapp" | "menu" | "visual";
type CheckItem = { key: CheckKey; label: string; status: Status; url: string; notes: string };
type Prospect = { id: string; name: string; segment: string; city: string; neighborhood: string; address: string; phone: string; checks: CheckItem[]; createdAt: string; updatedAt: string };
type SavedSearch = { id: string; location_query: string; search_terms: string[]; status: string; apify_run_id: string | null; dataset_id: string | null; result_count: number; results: any[]; error_message: string | null; max_charge_usd: number; created_at: string; completed_at: string | null };
const STORAGE_KEY = "wave-prospeccao-v1";
const definitions: { key: CheckKey; label: string }[] = [
  { key: "google", label: "Google / Perfil da empresa" },
  { key: "website", label: "Site institucional" },
  { key: "instagram", label: "Instagram" },
  { key: "facebook", label: "Facebook" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "menu", label: "Cardápio / catálogo digital" },
  { key: "visual", label: "Identidade visual e fotos" },
];
const blankChecks = (): CheckItem[] => definitions.map(item => ({ ...item, status: "verify", url: "", notes: "" }));
const emptyForm = { name: "", segment: "", city: "", neighborhood: "", address: "", phone: "" };
const statusLabel: Record<Status, string> = { present: "Encontrado", not_found: "Não identificado", issue: "Problema confirmado", verify: "A verificar" };
const statusStyle: Record<Status, string> = { present: "bg-emerald-50 text-emerald-700", not_found: "bg-slate-100 text-slate-600", issue: "bg-rose-50 text-rose-700", verify: "bg-amber-50 text-amber-700" };

export const Route = createFileRoute("/_authenticated/prospecting")({
  ssr: false,
  head: () => ({ meta: [{ title: "Prospecção — Wave" }, { name: "description", content: "Pesquisa e diagnóstico de presença digital de estabelecimentos." }] }),
  component: ProspectingPage,
});

function ProspectingPage() {
  const [items, setItems] = useState<Prospect[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [checks, setChecks] = useState<CheckItem[]>(blankChecks());
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filterCity, setFilterCity] = useState("");
  const [filterSegment, setFilterSegment] = useState("");
  const [searchLocation, setSearchLocation] = useState("Campo Largo, Paraná, Brasil");
  const [searchSegment, setSearchSegment] = useState("restaurantes");
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>([]);
  const [searching, setSearching] = useState(false);
  const db = supabase as any;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) setItems(JSON.parse(saved) as Prospect[]);
    } catch { toast.error("Não foi possível carregar os diagnósticos salvos neste navegador."); }
    void loadSavedSearches();
    setLoaded(true);
  }, []);

  const loadSavedSearches = async () => {
    const { data, error } = await db.from("wave_prospecting_searches").select("*").order("created_at", { ascending: false }).limit(50);
    if (error) { toast.error("Não foi possível carregar o histórico de pesquisas."); return; }
    setSavedSearches((data ?? []) as SavedSearch[]);
  };

  const updateSavedSearch = async (id: string, patch: Partial<SavedSearch>) => {
    const { data, error } = await db.from("wave_prospecting_searches").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).select().single();
    if (error) { toast.error("A pesquisa não pôde ser atualizada no histórico."); return null; }
    setSavedSearches(current => current.map(item => item.id === id ? data as SavedSearch : item));
    return data as SavedSearch;
  };

  const collectSearchResults = async (search: SavedSearch, waitForCompletion: boolean) => {
    if (!search.apify_run_id) return;
    const maxChecks = waitForCompletion ? 24 : 1;
    for (let attempt = 0; attempt < maxChecks; attempt++) {
      const response = await supabase.functions.invoke("wave-apify-prospecting", { body: { action: "status", runId: search.apify_run_id } });
      if (response.error || !response.data?.ok) { toast.error(response.data?.error || response.error?.message || "Não foi possível consultar o andamento."); return; }
      const status = String(response.data.status || "").toUpperCase();
      if (status === "SUCCEEDED") {
        const datasetId = response.data.datasetId || search.dataset_id;
        if (!datasetId) { await updateSavedSearch(search.id, { status: "failed", error_message: "Execução terminou sem dataset." }); return; }
        const resultResponse = await supabase.functions.invoke("wave-apify-prospecting", { body: { action: "results", datasetId } });
        if (resultResponse.error || !resultResponse.data?.ok) {
          await updateSavedSearch(search.id, { status: "failed", error_message: resultResponse.data?.error || resultResponse.error?.message || "Falha ao recuperar resultados." }); return;
        }
        const results = Array.isArray(resultResponse.data.results) ? resultResponse.data.results : [];
        await updateSavedSearch(search.id, { status: "succeeded", dataset_id: datasetId, results, result_count: results.length, completed_at: new Date().toISOString(), error_message: null });
        toast.success(results.length + " estabelecimentos salvos no histórico."); return;
      }
      if (["FAILED", "ABORTED", "TIMED-OUT"].includes(status)) {
        await updateSavedSearch(search.id, { status: "failed", error_message: "A coleta terminou com status " + status + "." });
        toast.error("A coleta não foi concluída. O registro ficou salvo no histórico."); return;
      }
      await updateSavedSearch(search.id, { status: "running", dataset_id: response.data.datasetId || search.dataset_id });
      if (!waitForCompletion) { toast.info("Pesquisa ainda em andamento. Você pode voltar depois e retomar."); return; }
      await new Promise(resolve => window.setTimeout(resolve, 5000));
    }
    toast.info("A pesquisa continua em andamento. Ficou salva; retome depois sem iniciar outra consulta.");
  };

  const startAutomatedSearch = async (event: FormEvent) => {
    event.preventDefault();
    if (!searchLocation.trim() || !searchSegment.trim() || searching) return;
    setSearching(true);
    try {
      const { data: authData, error: authError } = await supabase.auth.getUser();
      if (authError || !authData.user) throw new Error("Entre novamente na Wave para iniciar a pesquisa.");
      const { data: row, error: insertError } = await db.from("wave_prospecting_searches")
        .insert({ user_id: authData.user.id, location_query: searchLocation.trim(), search_terms: [searchSegment.trim()], status: "queued", max_charge_usd: 0.50 }).select().single();
      if (insertError) throw insertError;
      const started = await supabase.functions.invoke("wave-apify-prospecting", { body: { action: "start", locationQuery: searchLocation.trim(), searchStringsArray: [searchSegment.trim()] } });
      if (started.error || !started.data?.ok || !started.data.runId) {
        await updateSavedSearch(row.id, { status: "failed", error_message: started.data?.error || started.error?.message || "Não foi possível iniciar a coleta." });
        throw new Error(started.data?.error || started.error?.message || "Não foi possível iniciar a coleta.");
      }
      const saved = await updateSavedSearch(row.id, { status: "running", apify_run_id: started.data.runId, dataset_id: started.data.datasetId || null });
      if (saved) await collectSearchResults(saved, true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro ao iniciar pesquisa.");
    } finally {
      await loadSavedSearches();
      setSearching(false);
    }
  };

  const resumeSavedSearch = async (search: SavedSearch) => {
    await collectSearchResults(search, false);
    await loadSavedSearches();
  };

  const persist = (next: Prospect[]) => {
    setItems(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); }
    catch { toast.error("Não foi possível salvar. Verifique o espaço disponível no navegador."); }
  };
  const selectedItem = items.find(item => item.id === selected) ?? null;
  const filtered = useMemo(() => items.filter(item =>
    [item.name, item.segment, item.city, item.neighborhood, item.address].join(" ").toLowerCase().includes(query.toLowerCase()) &&
    (!filterCity || item.city.toLowerCase().includes(filterCity.toLowerCase())) &&
    (!filterSegment || item.segment.toLowerCase().includes(filterSegment.toLowerCase()))
  ), [items, query, filterCity, filterSegment]);
  const stats = useMemo(() => ({
    total: items.length,
    issues: items.reduce((sum, item) => sum + item.checks.filter(check => check.status === "issue").length, 0),
    verify: items.reduce((sum, item) => sum + item.checks.filter(check => check.status === "verify" || check.status === "not_found").length, 0),
    opportunities: items.reduce((sum, item) => sum + item.checks.filter(check => check.status === "issue" || check.status === "not_found").length, 0),
  }), [items]);

  const saveProspect = (event: FormEvent) => {
    event.preventDefault();
    if (!form.name.trim() || !form.city.trim()) { toast.error("Informe ao menos o nome do estabelecimento e a cidade."); return; }
    const now = new Date().toISOString();
    const nextItem: Prospect = { id: crypto.randomUUID(), ...form, name: form.name.trim(), city: form.city.trim(), checks, createdAt: now, updatedAt: now };
    persist([nextItem, ...items]);
    setSelected(nextItem.id);
    setForm(emptyForm);
    setChecks(blankChecks());
    toast.success("Estabelecimento adicionado ao diagnóstico.");
  };
  const updateCheck = (key: CheckKey, field: "status" | "url" | "notes", value: string) => {
    if (!selectedItem) return;
    const nextChecks = selectedItem.checks.map(check => check.key === key ? { ...check, [field]: value } : check);
    persist(items.map(item => item.id === selectedItem.id ? { ...item, checks: nextChecks, updatedAt: new Date().toISOString() } : item));
  };
  const removeItem = (item: Prospect) => {
    if (!window.confirm(`Excluir o diagnóstico de "${item.name}" deste navegador?`)) return;
    persist(items.filter(entry => entry.id !== item.id));
    setSelected(null);
    toast.success("Diagnóstico removido.");
  };

  if (selectedItem) return <main className="min-h-[calc(100vh-3.5rem)] bg-[#f6f9fd] px-4 py-7 text-slate-800 sm:px-7 sm:py-10"><div className="mx-auto max-w-6xl">
    <button onClick={() => setSelected(null)} className="mb-5 inline-flex items-center gap-2 text-sm font-medium text-slate-500 hover:text-slate-900"><ArrowLeft className="size-4" /> Voltar à prospecção</button>
    <div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[.18em] text-[#2998c9]">Ficha de diagnóstico</p><h1 className="mt-2 text-3xl font-bold">{selectedItem.name}</h1><p className="mt-1 text-sm text-slate-500">{[selectedItem.segment, selectedItem.neighborhood, selectedItem.city].filter(Boolean).join(" · ")}</p></div><button onClick={() => removeItem(selectedItem)} className="inline-flex items-center gap-2 rounded-lg border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50"><Trash2 className="size-4" /> Excluir</button></div>
    <div className="mt-6 grid gap-3 sm:grid-cols-3"><Stat label="Problemas confirmados" value={selectedItem.checks.filter(c=>c.status==="issue").length} tone="rose" /><Stat label="Não identificados" value={selectedItem.checks.filter(c=>c.status==="not_found").length} tone="slate" /><Stat label="A verificar" value={selectedItem.checks.filter(c=>c.status==="verify").length} tone="amber" /></div>
    <section className="mt-6 rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-7"><div className="flex items-center gap-3"><MapPin className="size-5 text-[#2998c9]" /><div><h2 className="font-bold">Informações do estabelecimento</h2><p className="text-sm text-slate-500">{[selectedItem.address, selectedItem.phone].filter(Boolean).join(" · ") || "Endereço e telefone não informados"}</p></div></div></section>
    <section className="mt-6 space-y-4"><div><h2 className="text-xl font-bold">Presença digital</h2><p className="mt-1 text-sm text-slate-500">Registre o que encontrou, a evidência e o que precisa ser corrigido. As informações são editáveis.</p></div>
      {selectedItem.checks.map(check => <article key={check.key} className="rounded-2xl border border-slate-200/80 bg-white p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div className="flex items-center gap-3"><div className="rounded-xl bg-cyan-50 p-3 text-[#2998c9]"><CheckIcon kind={check.key} /></div><div><h3 className="font-bold">{check.label}</h3><span className={`mt-1 inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${statusStyle[check.status]}`}>{statusLabel[check.status]}</span></div></div><select aria-label={`Status de ${check.label}`} value={check.status} onChange={e=>updateCheck(check.key,"status",e.target.value)} className="h-10 rounded-lg border bg-white px-3 text-sm"><option value="present">Encontrado</option><option value="not_found">Não identificado</option><option value="issue">Problema confirmado</option><option value="verify">A verificar</option></select></div>
        <div className="mt-4 grid gap-3 md:grid-cols-2"><label className="text-xs font-semibold text-slate-500">Link da evidência<input value={check.url} onChange={e=>updateCheck(check.key,"url",e.target.value)} placeholder="https://..." className="mt-1 h-10 w-full rounded-lg border bg-white px-3 text-sm font-normal text-slate-900" />{check.url && <a href={check.url} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-[#2998c9] hover:underline">Abrir fonte <ExternalLink className="size-3" /></a>}</label><label className="text-xs font-semibold text-slate-500">Observações / evidências<textarea value={check.notes} onChange={e=>updateCheck(check.key,"notes",e.target.value)} rows={2} placeholder="Ex.: link abre com erro, horário divergente, perfil sem endereço..." className="mt-1 w-full rounded-lg border bg-white px-3 py-2 text-sm font-normal text-slate-900" /></label></div>
      </article>)}
    </section>
    <p className="mt-5 text-xs text-slate-500">Última atualização: {new Date(selectedItem.updatedAt).toLocaleString("pt-BR")}. Dados armazenados somente neste navegador nesta versão inicial.</p>
  </div></main>;

  return <main className="min-h-[calc(100vh-3.5rem)] bg-[#f6f9fd] px-4 py-7 text-slate-800 sm:px-7 sm:py-10"><div className="mx-auto max-w-[1500px]">
    <div className="mb-7 flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[.2em] text-[#2998c9]">Inteligência comercial · Wave</p><h1 className="mt-2 text-3xl font-bold sm:text-4xl">Prospecção digital</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">Encontre lacunas na presença digital dos estabelecimentos, registre evidências e identifique onde a Wave pode oferecer uma solução.</p></div><span className="inline-flex items-center gap-2 rounded-full border bg-white px-3 py-2 text-xs font-semibold text-slate-500"><ShieldAlert className="size-4 text-amber-600" /> Diagnóstico com revisão manual</span></div>
    <section className="mb-7 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6">
      <div className="mb-4 flex items-center gap-3"><div className="rounded-xl bg-cyan-50 p-3 text-[#2998c9]"><Search className="size-5" /></div><div><h2 className="text-xl font-bold">Pesquisa automática no Google Maps</h2><p className="text-sm text-slate-500">Os resultados ficam salvos na sua conta para continuar as ligações depois.</p></div></div>
      <form onSubmit={startAutomatedSearch} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <label className="text-sm font-medium">Cidade / região<input value={searchLocation} onChange={e=>setSearchLocation(e.target.value)} placeholder="Ex.: Campo Largo, Paraná, Brasil" className="mt-1 h-11 w-full rounded-lg border bg-white px-3" /></label>
        <label className="text-sm font-medium">Segmento<input value={searchSegment} onChange={e=>setSearchSegment(e.target.value)} placeholder="Ex.: restaurantes" className="mt-1 h-11 w-full rounded-lg border bg-white px-3" /></label>
        <button disabled={searching} className="mt-auto inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#20cbb6] via-[#2998d8] to-[#6554e8] px-5 text-sm font-semibold text-white disabled:opacity-60"><Search className="size-4" /> {searching?"Pesquisando...":"Pesquisar (até 3)"}</button>
      </form>
      <p className="mt-3 text-xs text-amber-800">Teste protegido: até 3 estabelecimentos e limite máximo de US$ 0,50 por execução. Cada nova pesquisa pode consumir créditos.</p>
      <div className="mt-6 border-t pt-5">
        <div className="mb-3 flex items-center justify-between gap-3"><h3 className="font-bold">Histórico de pesquisas</h3><button type="button" onClick={()=>void loadSavedSearches()} className="text-xs font-semibold text-[#2998c9] hover:underline">Atualizar histórico</button></div>
        {savedSearches.length===0?<p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">Suas pesquisas concluídas ou em andamento aparecerão aqui.</p>:<div className="space-y-3">{savedSearches.map(search=><article key={search.id} className="rounded-xl border border-slate-200 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h4 className="font-semibold">{search.search_terms?.join(", ") || "Pesquisa"} · {search.location_query}</h4><p className="mt-1 text-xs text-slate-500">{new Date(search.created_at).toLocaleString("pt-BR")} · Limite US$ {Number(search.max_charge_usd).toFixed(2)}</p></div><span className={"rounded-full px-2.5 py-1 text-xs font-semibold " + (search.status==="succeeded"?"bg-emerald-50 text-emerald-700":search.status==="failed"?"bg-rose-50 text-rose-700":"bg-amber-50 text-amber-800")}>{search.status==="succeeded"?"Concluída":search.status==="failed"?"Falhou":search.status==="queued"?"Na fila":"Em andamento"}</span></div>
          {search.error_message&&<p className="mt-2 text-sm text-rose-700">{search.error_message}</p>}
          {search.status==="running"&&<button type="button" onClick={()=>void resumeSavedSearch(search)} className="mt-3 rounded-lg border px-3 py-2 text-xs font-semibold hover:bg-slate-50">Verificar / retomar sem nova cobrança</button>}
          {search.status==="succeeded"&&<div className="mt-3 space-y-2"><p className="text-xs font-semibold text-slate-600">{search.result_count} estabelecimentos encontrados · resultados guardados</p>{(search.results||[]).map((place:any,index:number)=><div key={String(place.placeId||place.url||place.title||index)} className="rounded-lg bg-slate-50 p-3"><p className="font-semibold text-sm">{place.title||place.name||"Estabelecimento"}</p><p className="mt-1 text-xs text-slate-600">{[place.categoryName,place.address,place.city].filter(Boolean).join(" · ")}</p><div className="mt-2 flex flex-wrap gap-3 text-xs">{place.phone&&<a className="font-semibold text-[#1685b8] hover:underline" href={"tel:"+place.phone}>Ligar: {place.phone}</a>}{place.website&&<a className="font-semibold text-[#1685b8] hover:underline" href={place.website} target="_blank" rel="noreferrer">Site</a>}{place.url&&<a className="font-semibold text-[#1685b8] hover:underline" href={place.url} target="_blank" rel="noreferrer">Abrir no Maps</a>}</div></div>)}</div>}
        </article>)}</div>}
      </div>
    </section>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Stat label="Estabelecimentos" value={stats.total} tone="blue" /><Stat label="Problemas confirmados" value={stats.issues} tone="rose" /><Stat label="Oportunidades sinalizadas" value={stats.opportunities} tone="amber" /><Stat label="Itens a verificar / não identificados" value={stats.verify} tone="slate" /></div>
    <div className="mt-7 grid items-start gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,.8fr)]">
      <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6"><div className="mb-5 flex items-center gap-3"><div className="rounded-xl bg-cyan-50 p-3 text-[#2998c9]"><Plus className="size-5" /></div><div><h2 className="text-xl font-bold">Adicionar estabelecimento</h2><p className="text-sm text-slate-500">Cadastre os dados encontrados para iniciar a análise.</p></div></div>
        <form onSubmit={saveProspect} className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-medium sm:col-span-2">Nome do estabelecimento *<input required maxLength={180} value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Ex.: Restaurante Central" className="mt-1 h-11 w-full rounded-lg border bg-white px-3" /></label><label className="text-sm font-medium">Segmento<input value={form.segment} onChange={e=>setForm({...form,segment:e.target.value})} placeholder="Restaurante, salão, oficina..." className="mt-1 h-11 w-full rounded-lg border bg-white px-3" /></label><label className="text-sm font-medium">Cidade *<input required value={form.city} onChange={e=>setForm({...form,city:e.target.value})} placeholder="Pinhais - PR" className="mt-1 h-11 w-full rounded-lg border bg-white px-3" /></label><label className="text-sm font-medium">Bairro<input value={form.neighborhood} onChange={e=>setForm({...form,neighborhood:e.target.value})} placeholder="Centro" className="mt-1 h-11 w-full rounded-lg border bg-white px-3" /></label><label className="text-sm font-medium">Telefone / WhatsApp<input value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})} placeholder="(00) 00000-0000" className="mt-1 h-11 w-full rounded-lg border bg-white px-3" /></label><label className="text-sm font-medium sm:col-span-2">Endereço<input value={form.address} onChange={e=>setForm({...form,address:e.target.value})} placeholder="Rua, número e complemento" className="mt-1 h-11 w-full rounded-lg border bg-white px-3" /></label>
          <div className="sm:col-span-2"><p className="mb-2 text-sm font-semibold">Ponto de partida do diagnóstico</p><div className="grid gap-2 sm:grid-cols-2">{checks.map(check=><label key={check.key} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"><span>{check.label}</span><select value={check.status} onChange={e=>setChecks(current=>current.map(c=>c.key===check.key?{...c,status:e.target.value as Status}:c))} className="h-8 max-w-36 rounded-md border bg-white px-2"><option value="verify">A verificar</option><option value="present">Encontrado</option><option value="not_found">Não identificado</option><option value="issue">Problema confirmado</option></select></label>)}</div></div>
          <button className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#20cbb6] via-[#2998d8] to-[#6554e8] px-5 text-sm font-semibold text-[#2998c9]-foreground hover:opacity-90 sm:col-span-2"><Save className="size-4" /> Salvar diagnóstico</button>
        </form>
      </section>
      <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6"><div className="mb-4 flex items-center gap-3"><div className="rounded-xl bg-cyan-50 p-3 text-[#2998c9]"><ClipboardCheck className="size-5" /></div><div><h2 className="text-xl font-bold">Como classificar</h2><p className="text-sm text-slate-500">Evite conclusões sem evidência.</p></div></div><div className="space-y-3">{(["present","issue","not_found","verify"] as Status[]).map(status=><div key={status} className="flex items-start gap-3"><span className={`mt-0.5 rounded-full px-2.5 py-1 text-xs font-semibold ${statusStyle[status]}`}>{statusLabel[status]}</span><p className="text-sm text-slate-500">{status==="present"?"Canal localizado e aparentemente disponível.":status==="issue"?"Falha observada e registrada com evidência.":status==="not_found"?"Não foi localizado nas fontes consultadas; não prova que não exista.":"Ainda precisa de conferência ou mais informações."}</p></div>)}</div><div className="mt-5 rounded-xl bg-amber-50 p-4 text-xs leading-5 text-amber-900"><strong>Importante:</strong> esta versão não faz varredura automática na internet. Registre fontes públicas e evidências manualmente; integrações de pesquisa serão adicionadas depois, com fontes e permissões adequadas.</div></section>
    </div>
    <section className="mt-8"><div className="mb-4 flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-xl font-bold">Estabelecimentos analisados</h2><p className="text-sm text-slate-500">{filtered.length} de {items.length} registros</p></div><div className="grid w-full gap-2 sm:w-auto sm:grid-cols-3"><div className="relative sm:col-span-1"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500"/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Nome, bairro ou cidade" className="h-10 w-full rounded-lg border bg-white pl-9 pr-3 text-sm"/></div><input value={filterCity} onChange={e=>setFilterCity(e.target.value)} placeholder="Filtrar cidade" className="h-10 rounded-lg border bg-white px-3 text-sm"/><input value={filterSegment} onChange={e=>setFilterSegment(e.target.value)} placeholder="Filtrar segmento" className="h-10 rounded-lg border bg-white px-3 text-sm"/></div></div>
      {!loaded?<p className="py-12 text-center text-sm text-slate-500">Carregando diagnósticos...</p>:filtered.length===0?<div className="rounded-2xl border border-dashed bg-white p-10 text-center"><Building2 className="mx-auto size-9 text-slate-500"/><h3 className="mt-3 font-semibold">Nenhum estabelecimento cadastrado</h3><p className="mt-1 text-sm text-slate-500">Adicione o primeiro estabelecimento para começar a mapear as oportunidades.</p></div>:<div className="grid gap-3 md:grid-cols-2">{filtered.map(item=>{const issues=item.checks.filter(c=>c.status==="issue").length;const opportunities=item.checks.filter(c=>c.status==="issue"||c.status==="not_found").length;return <button key={item.id} onClick={()=>setSelected(item.id)} className="rounded-2xl border border-slate-200/80 bg-white p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><h3 className="truncate font-bold">{item.name}</h3><p className="mt-1 text-sm text-slate-500">{[item.segment,item.neighborhood,item.city].filter(Boolean).join(" · ")}</p></div><Activity className="size-5 shrink-0 text-[#2998c9]"/></div><div className="mt-4 flex flex-wrap gap-2"><span className="rounded-full bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700">{issues} problemas</span><span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">{opportunities} oportunidades</span></div><p className="mt-4 text-xs text-slate-500">Atualizado em {new Date(item.updatedAt).toLocaleDateString("pt-BR")} · Abrir diagnóstico →</p></button>})}</div>}
    </section>
    <p className="mt-6 text-xs text-slate-500">Os registros desta primeira versão ficam salvos no armazenamento local deste navegador e não são compartilhados com outros dispositivos ou usuários.</p>
  </div></main>;
}

function Stat({ label, value, tone }: { label: string; value: number; tone: "blue" | "rose" | "amber" | "slate" }) {
  const styles = { blue: "bg-sky-50 text-sky-700", rose: "bg-rose-50 text-rose-700", amber: "bg-amber-50 text-amber-700", slate: "bg-slate-100 text-slate-700" };
  return <div className="rounded-2xl border border-slate-200/80 bg-white p-4"><p className="text-sm text-slate-500">{label}</p><p className={`mt-2 inline-flex rounded-xl px-3 py-1 text-2xl font-bold ${styles[tone]}`}>{value}</p></div>;
}
function CheckIcon({ kind }: { kind: CheckKey }) {
  const Icon = kind==="google"?MapPin:kind==="website"?Globe:kind==="instagram"?Instagram:kind==="facebook"?Facebook:kind==="whatsapp"?MessageCircle:kind==="menu"?Utensils:AlertTriangle;
  return <Icon className="size-5"/>;
}
