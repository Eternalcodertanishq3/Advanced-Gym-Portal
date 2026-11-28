"use client";

import React, { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { toast } from "sonner";
import {
  Facebook,
  Instagram,
  Twitter,
  Youtube,
  MapPin,
  Phone,
  Mail,
  ArrowRight,
} from "lucide-react";

export function MarketingFooter({ config = {} }: { config?: Record<string, any> }) {
  const currentYear = new Date().getFullYear();
  const gymName = config.gymName || "GymFlow SaaS";
  const gymLogo = config.gymLogo || "/logo-white.png";
  const address = config.gymAddress || "123 Elite Fitness Ave, Downtown, New York, NY 10001";
  const phone = config.contactPhone || "+1 (555) 000-8888";
  const email = config.supportEmail || "support@gymflowsaas.com";

  const [newsletterEmail, setNewsletterEmail] = useState("");
  const [subscribed, setSubscribed] = useState(false);

  const socials = [
    { icon: Instagram, href: config.instagramUrl, title: "Instagram" },
    { icon: Facebook, href: config.facebookUrl, title: "Facebook" },
    { icon: Twitter, href: config.twitterUrl, title: "Twitter" },
    { icon: Youtube, href: config.youtubeUrl, title: "YouTube" },
  ].filter((s) => typeof s.href === "string" && s.href.startsWith("http"));

  const nameParts = gymName.split(" ");
  const firstPart = nameParts[0];
  const restPart = nameParts.slice(1).join(" ");

  const handleNewsletterSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = newsletterEmail.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      toast.error("Please enter a valid work email address.");
      return;
    }
    setSubscribed(true);
    setNewsletterEmail("");
    toast.success("Subscribed to GymFlow growth & release updates!");
  };

  return (
    <footer className="relative overflow-hidden border-t border-white/5 bg-obsidian-950 pb-10 pt-20">
      {/* Decorative Gradient */}
      <div className="pointer-events-none absolute right-0 top-0 h-[500px] w-[500px] -translate-y-1/2 translate-x-1/2 rounded-full bg-brand-orange/5 blur-[120px]" />

      <div className="relative z-10 mx-auto max-w-7xl px-6">
        <div className="mb-20 grid grid-cols-1 gap-12 md:grid-cols-2 lg:grid-cols-4">
          {/* Brand Info */}
          <div className="space-y-6">
            <Link href="/" className="flex items-center gap-2">
              <div className="relative flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl bg-brand-orange">
                <Image
                  src={gymLogo}
                  alt={gymName}
                  width={32}
                  height={32}
                  className="object-contain"
                  style={{ width: "auto", height: "auto" }}
                />
              </div>
              <span className="font-display text-xl font-black uppercase tracking-tighter text-white">
                {firstPart} <span className="text-brand-orange">{restPart}</span>
              </span>
            </Link>
            <p className="text-sm leading-relaxed text-white/65">
              {config.gymMission ||
                "Rise above your limits. Transform your life with our elite trainers, state-of-the-art equipment, and a community built on grit and ambition."}
            </p>
            {socials.length > 0 && (
              <div className="flex items-center gap-4">
                {socials.map((social) => (
                  <a
                    key={social.title}
                    href={social.href}
                    aria-label={social.title}
                    title={social.title}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg bg-white/5 p-2 text-white/80 transition-colors hover:bg-brand-orange/20 hover:text-brand-orange"
                  >
                    <social.icon className="h-5 w-5" aria-hidden="true" />
                  </a>
                ))}
              </div>
            )}
          </div>

          {/* Quick Links */}
          <div className="space-y-6">
            <h4 className="font-bold text-white">Platform Navigation</h4>
            <ul className="space-y-4">
              <li>
                <Link
                  href="#roles"
                  className="text-sm text-white/65 transition-colors hover:text-brand-orange"
                >
                  Role Solutions
                </Link>
              </li>
              <li>
                <Link
                  href="#features"
                  className="text-sm text-white/65 transition-colors hover:text-brand-orange"
                >
                  Core Differentiators
                </Link>
              </li>
              <li>
                <Link
                  href="#roi-calculator"
                  className="text-sm text-white/65 transition-colors hover:text-brand-orange"
                >
                  ROI Calculator
                </Link>
              </li>
              <li>
                <Link
                  href="#compare"
                  className="text-sm text-white/65 transition-colors hover:text-brand-orange"
                >
                  Comparison Matrix
                </Link>
              </li>
              <li>
                <Link
                  href="#pricing"
                  className="text-sm text-white/65 transition-colors hover:text-brand-orange"
                >
                  SaaS Pricing &amp; Pilot
                </Link>
              </li>
            </ul>
          </div>

          {/* Contact */}
          <div className="space-y-6">
            <h4 className="font-bold text-white">Contact &amp; Support</h4>
            <ul className="space-y-4">
              <li className="flex items-start gap-3 text-sm text-white/65">
                <MapPin className="h-5 w-5 shrink-0 text-brand-orange" aria-hidden="true" />
                <span>{address}</span>
              </li>
              <li className="flex items-center gap-3 text-sm text-white/65">
                <Phone className="h-5 w-5 shrink-0 text-brand-orange" aria-hidden="true" />
                <a href={`tel:${phone}`} className="transition-colors hover:text-white">
                  {phone}
                </a>
              </li>
              <li className="flex items-center gap-3 text-sm text-white/65">
                <Mail className="h-5 w-5 shrink-0 text-brand-orange" aria-hidden="true" />
                <a href={`mailto:${email}`} className="transition-colors hover:text-white">
                  {email}
                </a>
              </li>
            </ul>
          </div>

          {/* Newsletter */}
          <div className="space-y-6">
            <h4 className="font-bold text-white">Stay Ahead</h4>
            <p className="text-sm text-white/65">
              Get modern gym growth strategies, retention tactics, and product release updates.
            </p>
            <form onSubmit={handleNewsletterSubmit} className="flex gap-2" noValidate>
              <label htmlFor="footer-newsletter-email" className="sr-only">
                Owner work email
              </label>
              <input
                id="footer-newsletter-email"
                type="email"
                value={newsletterEmail}
                onChange={(e) => setNewsletterEmail(e.target.value)}
                placeholder={subscribed ? "Thanks for subscribing!" : "Owner work email"}
                aria-label="Owner work email"
                className="w-full rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-sm text-white transition-colors placeholder:text-white/45 focus:border-brand-orange/60 focus:outline-none"
              />
              <button
                type="submit"
                aria-label="Subscribe to newsletter"
                title="Subscribe to newsletter"
                className="rounded-xl bg-brand-orange px-4 py-2.5 text-white shadow-lg shadow-brand-orange/20 transition-transform hover:scale-105"
              >
                <ArrowRight className="h-5 w-5" aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>

        {/* Bottom Bar */}
        <div className="flex flex-col items-center justify-between gap-6 border-t border-white/10 pt-10 md:flex-row">
          <p className="text-xs font-bold uppercase tracking-widest text-white/60">
            © {currentYear} {gymName.toUpperCase()} OPERATING SYSTEM. ALL RIGHTS RESERVED.
          </p>
          <div className="flex items-center gap-8">
            <Link
              href="/privacy"
              className="text-xs font-bold uppercase tracking-widest text-white/60 transition-colors hover:text-white"
            >
              Privacy Policy
            </Link>
            <Link
              href="/terms"
              className="text-xs font-bold uppercase tracking-widest text-white/60 transition-colors hover:text-white"
            >
              Terms of Service
            </Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
