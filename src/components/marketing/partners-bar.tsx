"use client";

import React from "react";

const partners = ["MATRIX", "ROGUE", "HAMMER STRENGTH", "LIFE FITNESS", "TECHNOGYM", "ELEIKO"];

export function PartnersBar() {
  return (
    <section
      aria-label="Official Equipment Partners"
      className="overflow-hidden border-y border-white/5 bg-obsidian-950 py-20"
    >
      <div className="mx-auto mb-10 max-w-7xl px-6 text-center">
        <p className="text-[10px] font-black uppercase tracking-[0.4em] text-white/50">
          Official Equipment Partners
        </p>
      </div>

      <div className="relative flex overflow-hidden">
        <div className="animate-marquee flex items-center gap-12 whitespace-nowrap py-4 md:gap-20">
          {partners.map((partner) => (
            <span
              key={partner}
              className="cursor-default select-none font-display text-3xl font-black tracking-tighter text-white/25 transition-colors hover:text-brand-orange/60 sm:text-4xl md:text-6xl"
            >
              {partner}
            </span>
          ))}
          <div aria-hidden="true" className="flex items-center gap-12 md:gap-20">
            {partners.map((partner, i) => (
              <span
                key={`dup-${i}`}
                className="cursor-default select-none font-display text-3xl font-black tracking-tighter text-white/25 transition-colors hover:text-brand-orange/60 sm:text-4xl md:text-6xl"
              >
                {partner}
              </span>
            ))}
          </div>
        </div>
      </div>

      <style jsx>{`
        @keyframes marquee {
          0% {
            transform: translateX(0);
          }
          100% {
            transform: translateX(-50%);
          }
        }
        .animate-marquee {
          animation: marquee 30s linear infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .animate-marquee {
            animation: none;
            flex-wrap: wrap;
            justify-content: center;
            white-space: normal;
          }
          .animate-marquee > div[aria-hidden="true"] {
            display: none;
          }
        }
      `}</style>
    </section>
  );
}
