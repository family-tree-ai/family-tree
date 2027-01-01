/**
 * Server-rendered responses for search crawlers and AI bots (#6):
 * - /robots.txt
 * - /sitemap.xml
 * - /llms.txt and /llms-full.txt
 * - /person/:id (semantic HTML + Open Graph + Schema.org Person JSON-LD + SPA handoff)
 * - /person/:id.md (token-efficient Markdown profile)
 * - / (bot-UA semantic HTML overview)
 */

import {
  formatDisplayName,
  formatLifeEvent,
  formatLifespan,
  formatNativeName,
  type PublicPerson,
  type PublicRelatives,
  type PublicTree,
} from './publicTree';

const BOT_USER_AGENT_RE =
  /\b(googlebot|bingbot|slurp|duckduckbot|baiduspider|yandexbot|applebot|gptbot|oai-searchbot|chatgpt-user|claudebot|claude-web|anthropic-ai|perplexitybot|perplexity-user|bytespider|ccbot|meta-externalagent|meta-externalfetcher|amazonbot|google-extended|facebookexternalhit|twitterbot|linkedinbot|slackbot|discordbot|whatsapp|telegrambot|pinterestbot|semrushbot|ahrefsbot)\b/i;

export function isBotUserAgent(userAgent: string | null): boolean {
  if (!userAgent) return false;
  return BOT_USER_AGENT_RE.test(userAgent);
}

export function normalizeSiteUrl(envSiteUrl: string | undefined, requestUrl: URL): string {
  const candidate = envSiteUrl?.trim();
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString().replace(/\/+$/, '');
      }
    } catch {
      // Fall back to request origin below.
    }
  }
  return requestUrl.origin.replace(/\/+$/, '');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeMarkdownText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function personHtmlUrl(siteUrl: string, id: string): string {
  return `${siteUrl}/person/${encodeURIComponent(id)}`;
}

export function personMarkdownUrl(siteUrl: string, id: string): string {
  return `${siteUrl}/person/${encodeURIComponent(id)}.md`;
}

export function personSpaUrl(siteUrl: string, id: string): string {
  return `${siteUrl}/#p=${encodeURIComponent(id)}`;
}

export function renderRobotsTxt(siteUrl: string, isProduction: boolean): string {
  if (!isProduction) {
    return 'User-agent: *\nDisallow: /\n';
  }

  return [
    '# My Family Tree — public historical records (deceased ancestors only)',
    'User-agent: *',
    'Allow: /',
    'Allow: /person/',
    'Allow: /llms.txt',
    'Allow: /llms-full.txt',
    'Allow: /sitemap.xml',
    'Disallow: /api/',
    'Disallow: /auth/',
    'Disallow: /admin/',
    'Disallow: /healthz',
    '',
    `Sitemap: ${siteUrl}/sitemap.xml`,
    '',
  ].join('\n');
}

export function renderSitemapXml(tree: PublicTree, siteUrl: string): string {
  const entries: string[] = [
    `  <url>\n    <loc>${escapeXml(`${siteUrl}/`)}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>`,
    `  <url>\n    <loc>${escapeXml(`${siteUrl}/llms.txt`)}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n  </url>`,
  ];

  for (const person of tree.deceasedList) {
    const loc = personHtmlUrl(siteUrl, person.id);
    entries.push(
      `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>\n  </url>`,
    );
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    '</urlset>',
    '',
  ].join('\n');
}

export function renderLlmsTxt(tree: PublicTree, siteUrl: string): string {
  const lines: string[] = [
    '# My Family Tree',
    '',
    '> Public historical genealogy archive containing deceased ancestors only. Living individuals and private member-only research copies are excluded for privacy.',
    '',
    '## Discovery',
    '',
    `- [Interactive Family Tree](${siteUrl}/): Full interactive genealogy explorer`,
    `- [Complete Deceased Ancestors Markdown](${siteUrl}/llms-full.txt): Consolidated structured Markdown record of all deceased ancestors`,
    `- [XML Sitemap](${siteUrl}/sitemap.xml): Crawlable index of all public ancestor pages`,
    '',
    `## Deceased Ancestors (${tree.deceasedList.length})`,
    '',
  ];

  if (tree.deceasedList.length === 0) {
    lines.push('No public historical ancestor records are currently published.');
  } else {
    for (const person of tree.deceasedList) {
      const name = escapeMarkdownText(formatDisplayName(person));
      const nativeName = formatNativeName(person);
      const lifespan = formatLifespan(person);
      const summaryParts: string[] = [];
      if (nativeName && nativeName !== name) summaryParts.push(escapeMarkdownText(nativeName));
      if (lifespan) summaryParts.push(lifespan);
      if (person.birth?.place) summaryParts.push(`Born: ${escapeMarkdownText(person.birth.place)}`);
      if (person.death?.place) summaryParts.push(`Died: ${escapeMarkdownText(person.death.place)}`);

      const suffix = summaryParts.length > 0 ? ` — ${summaryParts.join('; ')}` : '';
      lines.push(
        `- [${name}](${personMarkdownUrl(siteUrl, person.id)}) ([HTML](${personHtmlUrl(siteUrl, person.id)}))${suffix}`,
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function renderPersonMarkdown(
  person: PublicPerson,
  relatives: PublicRelatives,
  siteUrl: string,
): string {
  const name = escapeMarkdownText(formatDisplayName(person));
  const nativeName = formatNativeName(person);
  const lifespan = formatLifespan(person);
  const heading = lifespan ? `# ${name} (${lifespan})` : `# ${name}`;

  const lines: string[] = [
    heading,
    '',
    `- Canonical page: ${personHtmlUrl(siteUrl, person.id)}`,
    `- Interactive tree: ${personSpaUrl(siteUrl, person.id)}`,
  ];

  if (nativeName && nativeName !== name) {
    lines.push(`- Native name: ${escapeMarkdownText(nativeName)}`);
  }
  if (person.marriedName) {
    lines.push(`- Married surname: ${escapeMarkdownText(person.marriedName)}`);
  }
  if (person.nickname) {
    lines.push(`- Known as: ${escapeMarkdownText(person.nickname)}`);
  }

  const birth = formatLifeEvent(person.birth);
  const death = formatLifeEvent(person.death);
  const burial = formatLifeEvent(person.burial);
  if (birth) lines.push(`- Born: ${escapeMarkdownText(birth)}`);
  if (death) {
    const cause = person.death?.cause ? ` (${escapeMarkdownText(person.death.cause)})` : '';
    lines.push(`- Died: ${escapeMarkdownText(death)}${cause}`);
  }
  if (burial) lines.push(`- Buried: ${escapeMarkdownText(burial)}`);

  if (person.bio) {
    lines.push('', '## Biography', '', person.bio.trim());
  }

  if (person.facts && person.facts.length > 0) {
    lines.push('', '## Historical Facts', '');
    for (const fact of person.facts) {
      lines.push(`- **${escapeMarkdownText(fact.label)}:** ${escapeMarkdownText(fact.value)}`);
    }
  }

  const hasRelatives =
    relatives.parents.length > 0 ||
    relatives.spouses.length > 0 ||
    relatives.children.length > 0;

  if (hasRelatives) {
    lines.push('', '## Deceased Family Connections', '');
    const formatRefList = (people: PublicPerson[]) =>
      people
        .map((rel) => `[${escapeMarkdownText(formatDisplayName(rel))}](${personMarkdownUrl(siteUrl, rel.id)})`)
        .join(', ');

    if (relatives.parents.length > 0) {
      lines.push(`- Parents: ${formatRefList(relatives.parents)}`);
    }
    if (relatives.spouses.length > 0) {
      lines.push(`- Spouses: ${formatRefList(relatives.spouses)}`);
    }
    if (relatives.children.length > 0) {
      lines.push(`- Children: ${formatRefList(relatives.children)}`);
    }
  }

  if (person.documents && person.documents.length > 0) {
    lines.push('', '## Public Records & Documents', '');
    for (const doc of person.documents) {
      const label = escapeMarkdownText(doc.title || doc.name);
      lines.push(`- [${label}](${doc.url})`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function renderLlmsFullTxt(tree: PublicTree, siteUrl: string): string {
  const lines: string[] = [
    '# My Family Tree — Full Historical Compendium',
    '',
    '> Complete public historical genealogy compendium (deceased ancestors only). Living individuals and private member-only research source copies are excluded.',
    '',
    `- Site: ${siteUrl}/`,
    `- Index: ${siteUrl}/llms.txt`,
    `- Sitemap: ${siteUrl}/sitemap.xml`,
    `- Deceased ancestors included: ${tree.deceasedList.length}`,
    '',
  ];

  if (tree.deceasedList.length === 0) {
    lines.push('No public historical ancestor records are currently published.', '');
    return lines.join('\n');
  }

  for (const person of tree.deceasedList) {
    const relatives = tree.relatives.get(person.id) ?? {
      parents: [],
      spouses: [],
      children: [],
    };
    const section = renderPersonMarkdown(person, relatives, siteUrl)
      .replace(/^# /m, '## ')
      .replace(/^## /gm, '### ')
      .trimEnd();
    lines.push('---', '', section, '');
  }

  return lines.join('\n');
}

function buildPersonDescription(person: PublicPerson, relatives: PublicRelatives): string {
  const name = formatDisplayName(person);
  const parts: string[] = [];
  const birth = formatLifeEvent(person.birth);
  const death = formatLifeEvent(person.death);
  if (birth) parts.push(`Born ${birth}`);
  if (death) parts.push(`died ${death}`);
  if (relatives.parents.length > 0) {
    parts.push(
      `child of ${relatives.parents.map((p) => formatDisplayName(p)).join(' and ')}`,
    );
  }
  if (person.bio) {
    const snippet = person.bio.replace(/\s+/g, ' ').trim().slice(0, 160);
    if (snippet) parts.push(snippet);
  }
  if (parts.length === 0) {
    return `Historical genealogy profile for ${name} on My Family Tree.`;
  }
  return `${name} — ${parts.join('. ')}.`;
}

function buildPersonJsonLd(
  person: PublicPerson,
  relatives: PublicRelatives,
  siteUrl: string,
): Record<string, unknown> {
  const name = formatDisplayName(person);
  const alternateNames = [
    formatNativeName(person),
    person.nickname,
    person.marriedName ? `${person.firstName} ${person.marriedName}`.trim() : undefined,
  ].filter((v): v is string => Boolean(v && v !== name));

  const jsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Person',
    name,
    url: personHtmlUrl(siteUrl, person.id),
    description: buildPersonDescription(person, relatives),
  };

  if (person.firstName) jsonLd.givenName = person.firstName;
  if (person.lastName) jsonLd.familyName = person.lastName;
  if (alternateNames.length === 1) jsonLd.alternateName = alternateNames[0];
  if (alternateNames.length > 1) jsonLd.alternateName = alternateNames;
  if (person.sex === 'M') jsonLd.gender = 'Male';
  if (person.sex === 'F') jsonLd.gender = 'Female';
  if (person.photo) jsonLd.image = person.photo;
  if (person.birth?.date) jsonLd.birthDate = person.birth.date;
  if (person.birth?.place) {
    jsonLd.birthPlace = { '@type': 'Place', name: person.birth.place };
  }
  if (person.death?.date) jsonLd.deathDate = person.death.date;
  if (person.death?.place) {
    jsonLd.deathPlace = { '@type': 'Place', name: person.death.place };
  }

  const ref = (rel: PublicPerson) => ({
    '@type': 'Person',
    name: formatDisplayName(rel),
    url: personHtmlUrl(siteUrl, rel.id),
  });

  if (relatives.parents.length > 0) jsonLd.parent = relatives.parents.map(ref);
  if (relatives.spouses.length > 0) jsonLd.spouse = relatives.spouses.map(ref);
  if (relatives.children.length > 0) jsonLd.children = relatives.children.map(ref);

  return jsonLd;
}

const SHARED_STYLES = `
  body{margin:0;background:#faf7f0;color:#2b2620;font-family:Georgia,"Times New Roman",serif;line-height:1.6}
  .wrap{max-width:760px;margin:0 auto;padding:32px 20px 56px}
  header{border-bottom:1px solid #e4dccb;padding-bottom:16px;margin-bottom:24px}
  .brand{font-family:system-ui,-apple-system,sans-serif;font-size:14px;color:#6b5e4c;text-decoration:none;letter-spacing:.03em;text-transform:uppercase}
  h1{margin:8px 0 4px;font-size:32px;line-height:1.2}
  .subtitle{margin:0;color:#6b5e4c;font-size:18px}
  .card{background:#fff;border:1px solid #e7dfd0;border-radius:12px;padding:20px 24px;margin-bottom:18px;box-shadow:0 1px 3px rgba(43,38,32,.05)}
  .cta{display:inline-block;margin-top:14px;padding:10px 18px;border-radius:8px;background:#2f5d50;color:#fff;text-decoration:none;font-family:system-ui,-apple-system,sans-serif;font-size:14px;font-weight:600}
  dl{display:grid;grid-template-columns:130px 1fr;gap:8px 16px;margin:0}
  dt{font-family:system-ui,-apple-system,sans-serif;font-size:13px;font-weight:600;color:#6b5e4c}
  dd{margin:0}
  ul{padding-left:20px;margin:8px 0 0}
  li{margin:4px 0}
  a{color:#2f5d50}
  footer{margin-top:32px;font-family:system-ui,-apple-system,sans-serif;font-size:13px;color:#6b5e4c}
  .portrait{width:88px;height:88px;border-radius:50%;object-fit:cover;float:right;margin:0 0 12px 16px;border:2px solid #e7dfd0}
`;

export function renderPersonHtml(
  person: PublicPerson,
  relatives: PublicRelatives,
  siteUrl: string,
  isProduction: boolean,
): string {
  const name = formatDisplayName(person);
  const nativeName = formatNativeName(person);
  const lifespan = formatLifespan(person);
  const pageTitle = lifespan ? `${name} (${lifespan}) — My Family Tree` : `${name} — My Family Tree`;
  const description = buildPersonDescription(person, relatives);
  const canonicalUrl = personHtmlUrl(siteUrl, person.id);
  const markdownUrl = personMarkdownUrl(siteUrl, person.id);
  const spaUrl = personSpaUrl(siteUrl, person.id);
  const robotsContent = isProduction ? 'index, follow' : 'noindex, nofollow';
  const jsonLd = safeJsonLd(buildPersonJsonLd(person, relatives, siteUrl));

  const vitalRows: Array<[string, string]> = [];
  if (nativeName && nativeName !== name) vitalRows.push(['Native Name', nativeName]);
  if (person.marriedName) vitalRows.push(['Married Name', person.marriedName]);
  if (person.nickname) vitalRows.push(['Known As', person.nickname]);
  const birth = formatLifeEvent(person.birth);
  const death = formatLifeEvent(person.death);
  const burial = formatLifeEvent(person.burial);
  if (birth) vitalRows.push(['Born', birth]);
  if (death) {
    vitalRows.push(['Died', person.death?.cause ? `${death} (${person.death.cause})` : death]);
  }
  if (burial) vitalRows.push(['Buried', burial]);

  const renderRelList = (label: string, items: PublicPerson[]) => {
    if (items.length === 0) return '';
    const links = items
      .map(
        (rel) =>
          `<li><a href="${escapeHtml(personHtmlUrl(siteUrl, rel.id))}">${escapeHtml(formatDisplayName(rel))}</a>${formatLifespan(rel) ? ` (${escapeHtml(formatLifespan(rel)!)})` : ''}</li>`,
      )
      .join('');
    return `<h3>${escapeHtml(label)}</h3><ul>${links}</ul>`;
  };

  const relativesHtml = [
    renderRelList('Parents', relatives.parents),
    renderRelList('Spouses', relatives.spouses),
    renderRelList('Children', relatives.children),
  ]
    .filter(Boolean)
    .join('');

  const factsHtml =
    person.facts && person.facts.length > 0
      ? `<section class="card"><h2>Historical Facts</h2><dl>${person.facts
          .map((f) => `<dt>${escapeHtml(f.label)}</dt><dd>${escapeHtml(f.value)}</dd>`)
          .join('')}</dl></section>`
      : '';

  const docsHtml =
    person.documents && person.documents.length > 0
      ? `<section class="card"><h2>Public Records &amp; Documents</h2><ul>${person.documents
          .map(
            (doc) =>
              `<li><a href="${escapeHtml(doc.url)}" rel="noopener noreferrer">${escapeHtml(doc.title || doc.name)}</a></li>`,
          )
          .join('')}</ul></section>`
      : '';

  // Graceful SPA handoff for interactive human browsers only (bots, curl, and ?static=1 keep the semantic HTML page).
  const spaRedirectTarget = JSON.stringify(`/#p=${encodeURIComponent(person.id)}`)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(pageTitle)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <meta name="robots" content="${robotsContent}" />
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <link rel="alternate" type="text/markdown" href="${escapeHtml(markdownUrl)}" title="Markdown profile" />
  <meta property="og:type" content="profile" />
  <meta property="og:site_name" content="My Family Tree" />
  <meta property="og:title" content="${escapeHtml(pageTitle)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  ${person.photo ? `<meta property="og:image" content="${escapeHtml(person.photo)}" />` : ''}
  ${person.firstName ? `<meta property="profile:first_name" content="${escapeHtml(person.firstName)}" />` : ''}
  ${person.lastName ? `<meta property="profile:last_name" content="${escapeHtml(person.lastName)}" />` : ''}
  <meta name="twitter:card" content="${person.photo ? 'summary_large_image' : 'summary'}" />
  <meta name="twitter:title" content="${escapeHtml(pageTitle)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <script type="application/ld+json">${jsonLd}</script>
  <style>${SHARED_STYLES}</style>
  <script>
    (function(){
      var ua = navigator.userAgent || '';
      var isBot = /bot|crawl|spider|slurp|google|bing|gpt|claude|perplexity|anthropic|openai|facebook|twitter|linkedin|slack|discord|applebot|duckduck|whatsapp|telegram/i.test(ua);
      var isStatic = new URLSearchParams(location.search).has('static');
      if (!isBot && !navigator.webdriver && !isStatic && location.pathname.indexOf('/person/') === 0) {
        location.replace(${spaRedirectTarget});
      }
    })();
  </script>
</head>
<body>
  <div class="wrap">
    <header>
      <a class="brand" href="${escapeHtml(`${siteUrl}/`)}">My Family Tree</a>
      ${person.photo ? `<img class="portrait" src="${escapeHtml(person.photo)}" alt="${escapeHtml(name)}" />` : ''}
      <h1>${escapeHtml(name)}</h1>
      ${lifespan ? `<p class="subtitle">${escapeHtml(lifespan)}</p>` : ''}
      <a class="cta" href="${escapeHtml(spaUrl)}">Open in Interactive Family Tree</a>
    </header>
    <main>
      <article>
        ${
          vitalRows.length > 0
            ? `<section class="card"><h2>Vital Records</h2><dl>${vitalRows
                .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`)
                .join('')}</dl></section>`
            : ''
        }
        ${
          person.bio
            ? `<section class="card"><h2>Biography</h2><p>${escapeHtml(person.bio)}</p></section>`
            : ''
        }
        ${factsHtml}
        ${relativesHtml ? `<section class="card"><h2>Deceased Family Connections</h2>${relativesHtml}</section>` : ''}
        ${docsHtml}
      </article>
    </main>
    <footer>
      Public historical record (deceased ancestors only; living individuals are excluded for privacy).
      &middot; <a href="${escapeHtml(markdownUrl)}">Markdown</a>
      &middot; <a href="${escapeHtml(`${siteUrl}/llms.txt`)}">llms.txt</a>
      &middot; <a href="${escapeHtml(`${siteUrl}/sitemap.xml`)}">Sitemap</a>
    </footer>
  </div>
</body>
</html>
`;
}

export function renderHomeBotHtml(
  tree: PublicTree,
  siteUrl: string,
  isProduction: boolean,
): string {
  const title = 'My Family Tree — Public Historical Genealogy';
  const description = `Explore ${tree.deceasedList.length} public historical ancestor profiles on My Family Tree. Living individuals are excluded for privacy.`;
  const canonicalUrl = `${siteUrl}/`;
  const robotsContent = isProduction ? 'index, follow' : 'noindex, nofollow';

  const jsonLd = safeJsonLd({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: title,
    description,
    url: canonicalUrl,
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: tree.deceasedList.length,
      itemListElement: tree.deceasedList.slice(0, 100).map((person, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        url: personHtmlUrl(siteUrl, person.id),
        name: formatDisplayName(person),
      })),
    },
  });

  const listItems = tree.deceasedList
    .map((person) => {
      const name = formatDisplayName(person);
      const lifespan = formatLifespan(person);
      return `<li><a href="${escapeHtml(personHtmlUrl(siteUrl, person.id))}">${escapeHtml(name)}</a>${lifespan ? ` (${escapeHtml(lifespan)})` : ''}</li>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <meta name="robots" content="${robotsContent}" />
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <link rel="alternate" type="text/markdown" href="${escapeHtml(`${siteUrl}/llms.txt`)}" title="LLMs index" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="My Family Tree" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  <script type="application/ld+json">${jsonLd}</script>
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <div class="wrap">
    <header>
      <span class="brand">My Family Tree</span>
      <h1>Public Historical Family Tree</h1>
      <p class="subtitle">Deceased ancestors archive (${tree.deceasedList.length} records)</p>
    </header>
    <main>
      <section class="card">
        <p>This public index exposes historical records for deceased ancestors only. Living individuals and private member documents are excluded for privacy.</p>
        ${
          listItems
            ? `<ul>${listItems}</ul>`
            : '<p>No public historical ancestor records are currently published.</p>'
        }
      </section>
    </main>
    <footer>
      <a href="${escapeHtml(`${siteUrl}/llms.txt`)}">llms.txt</a>
      &middot; <a href="${escapeHtml(`${siteUrl}/llms-full.txt`)}">llms-full.txt</a>
      &middot; <a href="${escapeHtml(`${siteUrl}/sitemap.xml`)}">Sitemap</a>
      &middot; <a href="${escapeHtml(`${siteUrl}/privacy.html`)}">Privacy Policy</a>
    </footer>
  </div>
</body>
</html>
`;
}
