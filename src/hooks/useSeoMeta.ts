/**
 * useSeoMeta.ts
 * Dynamic SEO, OpenGraph, robots noindex, canonical & Schema.org JSON-LD manager for SPA pages.
 */

import { useEffect } from 'react';

export interface SeoMetaProps {
  title: string;
  description?: string;
  canonicalPath?: string;
  canonicalUrl?: string;
  noindex?: boolean;
  ogType?: 'website' | 'article';
  jsonLd?: Record<string, any>;
  enabled?: boolean;
}

const DEFAULT_BASE_URL = 'https://domexit.ru';

export function useSeoMeta({
  title,
  description,
  canonicalPath,
  canonicalUrl,
  noindex = false,
  ogType = 'website',
  jsonLd,
  enabled = true,
}: SeoMetaProps) {
  const jsonLdSerialized = jsonLd ? JSON.stringify(jsonLd) : '';

  useEffect(() => {
    if (!enabled) return;
    const originalTitle = document.title;
    document.title = title;

    const setMeta = (nameOrProperty: string, value: string, isProperty = false) => {
      const attr = isProperty ? 'property' : 'name';
      let el = document.querySelector(`meta[${attr}="${nameOrProperty}"]`) as HTMLMetaElement | null;
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute(attr, nameOrProperty);
        document.head.appendChild(el);
      }
      el.content = value;
    };

    if (description) {
      setMeta('description', description);
      setMeta('og:description', description, true);
      setMeta('twitter:description', description);
    }

    setMeta('og:title', title, true);
    setMeta('twitter:title', title);
    setMeta('og:type', ogType, true);

    const robotsEl = document.querySelector('meta[name="robots"]') as HTMLMetaElement | null;
    if (noindex) {
      setMeta('robots', 'noindex, nofollow');
    } else if (robotsEl) {
      robotsEl.remove();
    }

    const resolvedCanonical =
      canonicalUrl ||
      (canonicalPath
        ? `${DEFAULT_BASE_URL}${canonicalPath.startsWith('/') ? canonicalPath : `/${canonicalPath}`}`
        : undefined);

    if (resolvedCanonical) {
      setMeta('og:url', resolvedCanonical, true);
      let canonicalEl = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
      if (!canonicalEl) {
        canonicalEl = document.createElement('link');
        canonicalEl.rel = 'canonical';
        document.head.appendChild(canonicalEl);
      }
      canonicalEl.href = resolvedCanonical;
    }

    let jsonLdScript = document.getElementById('domexit-jsonld') as HTMLScriptElement | null;
    if (jsonLdSerialized) {
      if (!jsonLdScript) {
        jsonLdScript = document.createElement('script');
        jsonLdScript.id = 'domexit-jsonld';
        jsonLdScript.type = 'application/ld+json';
        document.head.appendChild(jsonLdScript);
      }
      jsonLdScript.textContent = jsonLdSerialized;
    } else if (jsonLdScript) {
      jsonLdScript.remove();
    }

    return () => {
      document.title = originalTitle;
      const script = document.getElementById('domexit-jsonld');
      if (script) script.remove();
      if (noindex) {
        const robots = document.querySelector('meta[name="robots"]');
        if (robots) robots.remove();
      }
    };
  }, [title, description, canonicalPath, canonicalUrl, noindex, ogType, jsonLdSerialized, enabled]);
}
