import GeneratorApp from "@/components/GeneratorApp";
import { EVENT_META } from "@/lib/constants";

export default function Home() {
  return (
    <div className="shell">
      <header className="topbar">
        <a className="topbar__brand" href="#top" aria-label="HH Goa 2026 home">
          <img
            className="topbar__logo"
            src="/assets/hh-logo.svg"
            alt=""
            width={40}
            height={40}
          />
          <span className="topbar__wordmark">
            HH GOA <em>’26</em>
          </span>
        </a>
        <div className="topbar__meta">
          HACKER HOUSE GOA · 28—31 OCT
          <br />
          GOA, INDIA · #FrameInGoa
        </div>
      </header>

      <main id="top">
        <section className="hero">
          <h1 className="hero__title">
            HH GOA <em>2026</em>
          </h1>
          <p className="hero__subtitle">FRAME YOUR BUILD.</p>
          <p className="hero__copy">
            Turn your photo into an HH Goa 2026 builder stamp. A collectible
            postage frame, a real PNG, generated entirely in your browser.
          </p>
        </section>

        <GeneratorApp />
      </main>

      <footer className="footer">
        <p className="footer__brand">
          HH GOA <em>2026</em>
        </p>
        <p className="footer__line">
          {EVENT_META.statement} · GOA, INDIA · 28—31 OCT 2026
        </p>
        <p className="footer__line">
          {EVENT_META.builderTag} · #FrameInGoa
        </p>
      </footer>
    </div>
  );
}
