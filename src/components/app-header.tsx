"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BookOpen,
  Captions,
  History,
  LogOut,
  Map,
  Menu,
  Search,
  Swords,
  Target,
  X,
  CalendarDays,
  MessagesSquare,
} from "lucide-react";
import { useState } from "react";
import { ThemeToggle } from "./theme-toggle";
import styles from "./app-header.module.css";

type AppHeaderProps = {
  compact?: boolean;
  title?: string;
  trailing?: React.ReactNode;
};

const navItems = [
  { href: "/train", label: "Train", icon: CalendarDays },
  { href: "/library", label: "Library", icon: BookOpen },
  { href: "/divisions", label: "Divisions", icon: Search },
  { href: "/plans", label: "Plans", icon: Map },
  { href: "/game", label: "My Game", icon: Swords },
  { href: "/focus", label: "Focus", icon: Target },
  { href: "/history", label: "History", icon: History },
  { href: "/captions", label: "Captions", icon: Captions },
];

export function AppHeader({ compact = false, title, trailing }: AppHeaderProps) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  return (
    <header className={`app-header ${compact ? "app-header--compact" : ""}`}>
      <div className="app-header__inner">
        <Link className="brand" href="/train" aria-label="BJJ Notes training">
          <span className="brand__mark" aria-hidden="true" />
          <span className={styles.brandName}>BJJ Notes</span>
        </Link>
        <Link
          href="/coach"
          className={styles.coach}
          aria-current={pathname === "/coach" ? "page" : undefined}
        >
          <MessagesSquare size={16} /> Coach
        </Link>
        <nav className={`app-nav desktop-only ${styles.navigation}`} aria-label="Sections">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={pathname.startsWith(item.href) ? "is-active" : ""}
              aria-current={pathname.startsWith(item.href) ? "page" : undefined}
            >
              <item.icon size={14} />
              {item.label}
            </Link>
          ))}
        </nav>
        {title ? <p className="app-header__title truncate">{title}</p> : null}
        <div className="app-header__actions">
          <Link
            className="icon-button"
            href="/library?search=1#library-search"
            aria-label="Search video titles and transcripts"
            title="Search video titles and transcripts"
          >
            <Search size={17} />
          </Link>
          {trailing}
          <ThemeToggle />
          <button
            className={`icon-button mobile-only ${styles.menuToggle}`}
            type="button"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? <X size={18} /> : <Menu size={18} />}
          </button>
          <Link className="button button--ghost desktop-only" href="/api/auth/signout">
            <LogOut size={15} />
            Sign out
          </Link>
        </div>
      </div>
      {open ? (
        <div className={`mobile-menu ${styles.menu}`}>
          {navItems.map((item) => (
            <Link
              key={item.href}
              className="button button--ghost"
              href={item.href}
              onClick={() => setOpen(false)}
            >
              <item.icon size={15} />
              {item.label}
            </Link>
          ))}
          <Link className="button button--ghost" href="/api/auth/signout">
            <LogOut size={15} />
            Sign out
          </Link>
        </div>
      ) : null}
    </header>
  );
}
