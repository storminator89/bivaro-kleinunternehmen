import type { Metadata } from 'next';
import { OfferSummary, SupportContact } from '@/components/public/offer-summary';
import Link from 'next/link';
import { PilotAccess } from '@/components/public-accounting/pilot-access';
import { SwitchingChecklist } from '@/components/public-accounting/switching-checklist';
import { PilotDemo } from '@/components/public-accounting/pilot-demo';
import { pilotGuides } from '@/components/public-accounting/pilot-guides';
import styles from '@/components/public-accounting/pilot-public.module.css';
import { getSupportedEURYears } from '@/lib/eur-line-mapping';

export const metadata: Metadata = { title: 'Bivaro Hilfe – erster Start, Rechnungen und Belege', description: 'Öffentliche Aufgabenhilfe für den ersten einfachen Rechnungsablauf: Einrichtung, Zahlung, Ausgaben und Export. Mit klaren Grenzen und Zugangshinweisen.' };

export default function HelpPage() {
  return <div className={styles.page}>
    <header className={styles.helpHeader}><Link className={styles.textLink} href="/">Zur Produktübersicht</Link><h1>Hilfe</h1></header>
    <div className={styles.guideLayout}>
      <nav className={styles.guideIndex} aria-label="Aufgabenhilfe"><a href="#demo">Beispielablauf ohne Anmeldung</a><ol>{pilotGuides.map(guide => <li key={guide.id}><a href={`#${guide.id}`}>{guide.title}</a></li>)}</ol><a href="#steuerprofil">Steuerprofil verstehen</a><a href="#umfang">Umfang und Grenzen</a><a href="#zugang">Zugang und Unterstützung</a><a href="#umstieg">Umstieg vorbereiten</a></nav>
      <div className={styles.guideBody}>
        <details className={styles.disclosure}><summary>Vor dem Start</summary><p>Steuerstatus, Betrieb und Sicherung vorab klären. Keine Steuer- oder Rechtsberatung.</p></details>
        <section id="demo" className={styles.guideSection} aria-labelledby="demo-heading"><h2 id="demo-heading">Ein Beispiel von Rechnung bis Übergabe</h2><PilotDemo /></section>
        {pilotGuides.map((guide, index) => <section className={styles.guideSection} id={guide.id} key={guide.id} aria-labelledby={`${guide.id}-title`}><div className={styles.guideTitle}><span className={styles.stepNumber} aria-hidden="true">{index + 1}</span><div><h2 id={`${guide.id}-title`}>{guide.title}</h2></div></div><ol className={styles.instructions}>{guide.steps.map(step => <li key={step}>{step}</li>)}</ol><details className={styles.caution}><summary>Hinweise</summary><p>{guide.caution}</p></details><div className={styles.contextLinks}>{guide.links.map(link => <Link href={link.href} key={link.href}>{link.label}</Link>)}</div></section>)}
        <section id="steuerprofil" className={styles.guideSection} aria-labelledby="tax-profile-heading"><h2 id="tax-profile-heading">Steuerprofil</h2><details className={styles.disclosure}><summary>Details</summary><p>Kleingewerbe ≠ Kleinunternehmer nach § 19 UStG.</p><ul className={styles.checklist}><li>„Gültig ab“ eintragen. Im Zweifel „Noch nicht geklärt“ wählen.</li><li>Berechtigung und Wechsel selbst prüfen.</li><li>Bestehende Rechnungen bleiben unverändert. Neue einzeln prüfen.</li><li>Regelbesteuerung ohne vollständige Vorsteuerbuchhaltung oder Voranmeldung.</li></ul><div className={styles.contextLinks}><Link href="/settings#fiscal-profile">Steuerprofil öffnen</Link></div></details></section>
        <section id="umfang" className={styles.guideSection} aria-labelledby="scope-heading"><h2 id="scope-heading">Umfang und Grenzen</h2><details className={styles.disclosure}><summary>Details</summary><p>Einfache Inlandsvorgänge in Euro, manuell erfasst.</p><dl className={styles.boundaries}><div><dt>Unterstützende Werkzeuge</dt><dd>Kunden, Rechnungen, Einnahmen, Ausgaben, Belege und Berichte.</dd></div><div><dt>Automatik bewusst freigeben</dt><dd>Kein Bankabgleich. KI sendet Belege an Ihren Anbieter und kann kostenpflichtig sein. Automatik für neue geeignete Uploads separat freigeben. Original, Vorschlag, Zahlung und Buchung selbst prüfen.</dd></div><div><dt>Keine vollständige Steuerlösung</dt><dd>Keine Steuerberatung, keine ELSTER-Einreichung, kein zugesicherter DATEV-Import und keine vollständige Regelbesteuerungs- oder Lohnbuchhaltung. Die EÜR-Übertragungshilfe verwendet nur die verifizierten Jahreszuordnungen für {getSupportedEURYears().join(', ')} und bleibt eine begrenzte Arbeitsunterlage.</dd></div><div><dt>Vorher gesondert prüfen</dt><dd>Ausland, Reverse Charge, Anzahlungen, Schlussrechnungen, Erstattungen, komplexe Anlagen, Kassenbetriebe und gemeinsame Zugänge.</dd></div></dl></details></section>
        <section id="zugang" className={styles.guideSection} aria-labelledby="access-heading"><h2 id="access-heading">Zugang</h2><PilotAccess /><SupportContact /><details className={styles.disclosure}><summary>Mit dem Betreiber klären</summary><ul className={styles.checklist}><li>Selfhosting, betreute Installation oder SaaS</li><li>Kosten, Einrichtung, Updates, Sicherung und Support</li><li>Kontakt, Zugang und Datenübergabe beim Ausstieg</li><li>Vertrag, Datenschutz und Kanzleiformat</li></ul><p>Nur für diese Installation. Kein Kauf, keine neue Firmeninstanz.</p></details><div className={styles.contextLinks}><Link href="/help/access">Zugang verloren oder Betriebsstörung?</Link><a href="#angebot">Angebot und Kontakt</a></div></section>
        <section id="umstieg" className={styles.guideSection} aria-labelledby="switching-heading"><h2 id="switching-heading">Umstieg vorbereiten</h2><SwitchingChecklist /></section>
        <OfferSummary />
      </div>
    </div>
  </div>;
}
