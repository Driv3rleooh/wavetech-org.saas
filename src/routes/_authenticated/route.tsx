import { createFileRoute, Outlet, redirect, Link, useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Home, BriefcaseBusiness, QrCode, Users, Search, UserRound, Menu, PanelLeftClose, PanelLeftOpen, MessageCircle, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

const navigation = [
  { label: "Início", to: "/", icon: Home },
  { label: "Projetos", to: "/projects", icon: BriefcaseBusiness },
  { label: "Web Cartões", to: "/web-cards", icon: QrCode },
  { label: "Clientes", to: "/clients", icon: Users },
  { label: "Prospecção", to: "/prospecting", icon: Search },
  { label: "Meu perfil", to: "/profile", icon: UserRound },
] as const;

function PersistentSidebar() {
  const location = useLocation();
  const [expanded, setExpanded] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("wave-sidebar-expanded");
      if (saved !== null) setExpanded(saved === "true");
    } catch { /* armazenamento indisponível: mantém o padrão */ }
  }, []);

  const toggleExpanded = () => {
    setExpanded(current => {
      const next = !current;
      try { window.localStorage.setItem("wave-sidebar-expanded", String(next)); } catch { /* ignora */ }
      return next;
    });
  };

  const sidebarContent = (
    <>
      <div className="flex items-center justify-between px-3 pb-4">
        <span className="text-[11px] font-bold uppercase tracking-[.18em] text-slate-400">{expanded ? "Navegação" : "Wave"}</span>
        <button type="button" onClick={() => setMobileOpen(false)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 lg:hidden" aria-label="Fechar menu"><X className="size-4" /></button>
      </div>
      <nav aria-label="Navegação principal" className="space-y-1">
        {navigation.map(item => {
          const Icon = item.icon;
          const active = location.pathname === item.to || (item.to !== "/" && location.pathname.startsWith(item.to + "/"));
          return <Link key={item.to} to={item.to} onClick={() => setMobileOpen(false)} title={!expanded ? item.label : undefined}
            className={"group flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors " + (active ? "bg-gradient-to-r from-cyan-50 to-blue-50 text-sky-800 ring-1 ring-sky-100" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900")}>
            <Icon className={"size-[18px] shrink-0 " + (active ? "text-sky-600" : "text-slate-400 group-hover:text-slate-600")} />
            {expanded && <span>{item.label}</span>}
            {expanded && active && <span className="ml-auto size-1.5 rounded-full bg-sky-500" />}
          </Link>;
        })}
      </nav>
      {expanded && <div className="mt-auto rounded-xl border border-sky-100 bg-gradient-to-br from-cyan-50 to-blue-50 p-3">
        <p className="text-xs font-bold text-slate-700">Precisa de ajuda?</p>
        <p className="mt-1 text-[11px] leading-4 text-slate-500">Fale com o suporte da Wave pelo WhatsApp.</p>
        <a href="https://wa.me/5541995821280" target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-2 text-xs font-bold text-sky-700 hover:underline"><MessageCircle className="size-4" /> Falar com suporte</a>
      </div>}
    </>
  );

  return <>
    <button type="button" onClick={() => setMobileOpen(true)} className="fixed left-3 top-[4.4rem] z-40 rounded-xl border border-slate-200 bg-white p-2.5 text-slate-700 shadow-lg lg:hidden" aria-label="Abrir menu"><Menu className="size-5" /></button>
    {mobileOpen && <button type="button" aria-label="Fechar menu" onClick={() => setMobileOpen(false)} className="fixed inset-0 z-40 bg-slate-950/35 lg:hidden" />}
    <aside className={"fixed bottom-0 left-0 top-14 z-40 flex flex-col border-r border-slate-200/80 bg-white/95 px-3 py-5 shadow-[8px_0_30px_rgba(15,23,42,.04)] backdrop-blur-xl transition-all duration-200 " + (expanded ? "w-64" : "w-[76px]") + " " + (mobileOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0")}>
      {sidebarContent}
      <button type="button" onClick={toggleExpanded} className="mt-4 hidden min-h-10 items-center gap-3 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-500 hover:bg-slate-50 lg:flex" aria-label={expanded ? "Ocultar barra lateral" : "Mostrar barra lateral"}>
        {expanded ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
        {expanded && "Ocultar menu"}
      </button>
    </aside>
    {!expanded && <button type="button" onClick={toggleExpanded} className="fixed bottom-5 left-[86px] z-30 hidden rounded-xl border border-slate-200 bg-white p-2.5 text-slate-600 shadow-md hover:bg-slate-50 lg:block" aria-label="Mostrar barra lateral" title="Mostrar menu"><PanelLeftOpen className="size-4" /></button>}
    <div className={"hidden lg:block " + (expanded ? "w-64 shrink-0" : "w-[76px] shrink-0")} />
  </>;
}

function OceanExperience() {

  useEffect(() => {
    const root = document.documentElement;
    let frame = 0;
    const updateProgress = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const scrollable = document.documentElement.scrollHeight - window.innerHeight;
        const progress = scrollable > 0 ? Math.min(1, Math.max(0, window.scrollY / scrollable)) : 0;
        root.style.setProperty("--ocean-progress", progress.toFixed(4));
      });
    };
    updateProgress();
    window.addEventListener("scroll", updateProgress, { passive: true });
    window.addEventListener("resize", updateProgress);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", updateProgress);
      window.removeEventListener("resize", updateProgress);
      root.style.removeProperty("--ocean-progress");
    };
  }, []);

  return (
    <div className="ocean-experience">
      <div className="ocean-backdrop" aria-hidden="true">
        <div className="ocean-sky" />
        <div className="ocean-horizon" />
        <div className="ocean-water ocean-water-back" />
        <div className="ocean-water ocean-water-front" />
        <div className="ocean-foam" />
        <div className="ocean-shore" />
      </div>
      <div className="ocean-content"><div className="flex min-h-[calc(100vh-3.5rem)]"><PersistentSidebar /><div className="min-w-0 flex-1"><Outlet /></div></div></div>
    </div>
  );
}

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/auth" });
  },
  component: OceanExperience,
});
