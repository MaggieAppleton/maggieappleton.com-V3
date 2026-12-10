import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

import { EditorServiceError } from "../../server/errors.mjs";

const MAX_SENTENCE = 2000;
const MAX_CLAIM = 500;
const MAX_PAGE_BYTES = 256_000;
const MAX_PAGE_TEXT = 40_000;
const MAX_CANDIDATES = 5;

function invalid(message) {
	return new EditorServiceError(400, "invalid_citation_request", message);
}

function object(value) {
	if (typeof value === "string") {
		try { return JSON.parse(value); } catch { return null; }
	}
	return value && typeof value === "object" ? value : null;
}

function meaningful(value, maximum) {
	return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function publicIp(address) {
	const family = isIP(address);
	if (family === 4) {
		const [a, b, c] = address.split(".").map(Number);
		return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
			(a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && c <= 2))) ||
			(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
			(a === 203 && b === 0 && c === 113));
	}
	if (family === 6) return /^[23][0-9a-f]{3}:/i.test(address) && !/^2001:db8:/i.test(address);
	return false;
}

export function publicCitationUrl(value) {
	try {
		const url = new URL(value);
		const hostname = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
		if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
			(url.port && !["80", "443"].includes(url.port)) ||
			(!hostname.includes(".") && !isIP(hostname)) ||
			/(?:^|\.)(?:localhost|local|internal)$/i.test(hostname)) return null;
		if (isIP(hostname) && !publicIp(hostname)) return null;
		return url;
	} catch { return null; }
}

function decodeEntities(value) {
	const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
	return value.replace(/&(#(?:x[0-9a-f]+|[0-9]+)|[a-z]+);/gi, (full, entity) => {
		if (entity[0] !== "#") return named[entity.toLowerCase()] ?? full;
		const code = entity[1]?.toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
		return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
	});
}

function pageContent(html) {
	if (typeof html !== "string") return { title: "", publisher: "", text: "" };
	html = html.slice(0, MAX_PAGE_BYTES);
	const title = decodeEntities(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "")
		.replace(/\s+/g, " ").trim().slice(0, 180);
	const siteNameTag = [...html.matchAll(/<meta\b[^>]*>/gi)].find(([tag]) =>
		/\b(?:property|name)\s*=\s*(["'])og:site_name\1/i.test(tag));
	const publisher = decodeEntities(siteNameTag?.[0].match(/\bcontent\s*=\s*(["'])(.*?)\1/i)?.[2] ?? "")
		.replace(/\s+/g, " ").trim().slice(0, 100);
	const text = decodeEntities(html
		.replace(/<(?:script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\s*(?:script|style|noscript|svg|template)\s*>/gi, " ")
		.replace(/<[^>]*>/g, " "))
		.replace(/\s+/g, " ").trim().slice(0, MAX_PAGE_TEXT);
	return { title, publisher, text };
}

const clean = (value, maximum = 4000) => decodeEntities(String(value ?? "").replace(/<[^>]*>/g, " "))
	.replace(/\s+/g, " ").trim().slice(0, maximum);

function metaTags(html) {
	const tags = [];
	for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
		const attribute = (name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"))?.[2];
		const key = attribute("name") ?? attribute("property") ?? attribute("itemprop");
		const content = attribute("content");
		if (key && content != null) tags.push({ key: key.trim().toLowerCase(), content: clean(content) });
	}
	return tags;
}

/** "Esterman, Michael" reads as "Michael Esterman"; other spellings stay as written. */
function displayName(name) {
	const value = clean(name, 200);
	const parts = value.split(",").map((part) => part.trim());
	return parts.length === 2 && parts[0] && parts[1] && !/\d/.test(value) ? `${parts[1]} ${parts[0]}` : value;
}

function yearOf(value) {
	return String(value ?? "").match(/\b(1[5-9]\d{2}|20\d{2})\b/)?.[1] ?? "";
}

function authorText(list) {
	const names = list.filter(Boolean);
	if (names.length <= 1) return names[0] ?? "";
	if (names.length === 2) return `${names[0]} and ${names[1]}`;
	if (names.length <= 4) return names.join(", ");
	return `${names.slice(0, 2).join(", ")}, et al.`;
}

function bibliographic({ title = "", authorList = [], year = "", abstract = "", doi = "", publisher = "", scholarly = false }) {
	const authors = authorList.map(displayName).filter(Boolean).slice(0, 50);
	return {
		title: clean(title, 400).replace(/(?<!\.)\.$/, ""), authors: authorText(authors), authorList: authors,
		year: yearOf(year), abstract: clean(abstract, 4000).replace(/^abstract[:.]?\s+/i, ""),
		doi: clean(doi, 200), publisher: clean(publisher, 200), scholarly,
	};
}

/** Bibliographic metadata from Highwire (citation_*), Dublin Core, Open Graph and <title>. */
export function academicMetadata(html) {
	if (typeof html !== "string") return bibliographic({});
	html = html.slice(0, MAX_PAGE_BYTES);
	const tags = metaTags(html);
	const all = (...keys) => keys.flatMap((key) => tags.filter((tag) => tag.key === key).map((tag) => tag.content)).filter(Boolean);
	const first = (...keys) => all(...keys)[0] ?? "";
	const pageTitle = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
	let authorList = all("citation_author");
	if (!authorList.length) authorList = all("dc.creator", "dcterms.creator");
	if (!authorList.length) authorList = all("citation_authors").flatMap((value) => value.split(/\s*;\s*/));
	if (!authorList.length) authorList = all("author", "article:author").filter((value) => !/^https?:/i.test(value));
	const scholarly = tags.some((tag) => /^(?:citation_|dc\.|dcterms\.|prism\.)/.test(tag.key));
	return bibliographic({
		title: first("citation_title", "dc.title", "dcterms.title", "og:title", "twitter:title") || pageTitle,
		authorList,
		year: first("citation_publication_date", "citation_date", "citation_online_date", "citation_year",
			"dc.date", "dcterms.issued", "dc.date.issued", "prism.publicationdate", "article:published_time"),
		abstract: first("citation_abstract", "dc.description", "dcterms.abstract", "description", "og:description", "twitter:description"),
		doi: first("citation_doi", "dc.identifier").replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, "")
			.match(/^10\.\d{4,9}\/\S+$/)?.[0] ?? "",
		publisher: first("citation_journal_title", "citation_conference_title", "citation_publisher", "dc.publisher", "og:site_name"),
		scholarly,
	});
}

function xmlText(xml, tag) {
	return xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"))?.[1] ?? "";
}

function xmlAll(xml, tag) {
	return [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi"))].map((match) => match[1]);
}

export function crossrefMetadata(json) {
	const work = object(json)?.message;
	if (!work || typeof work !== "object") return null;
	const parts = (work.issued ?? work["published-print"] ?? work["published-online"] ?? work.created)?.["date-parts"]?.[0];
	return bibliographic({
		title: Array.isArray(work.title) ? work.title[0] : work.title,
		authorList: (Array.isArray(work.author) ? work.author : [])
			.map((author) => [author.given, author.family].filter(Boolean).join(" ") || author.name),
		year: Array.isArray(parts) ? parts[0] : "",
		abstract: work.abstract,
		doi: work.DOI,
		publisher: Array.isArray(work["container-title"]) ? work["container-title"][0] : work.publisher,
		scholarly: true,
	});
}

export function arxivMetadata(xml) {
	const entry = typeof xml === "string" ? xmlText(xml, "entry") : "";
	if (!entry || !xmlText(entry, "title")) return null;
	return bibliographic({
		title: xmlText(entry, "title"),
		authorList: xmlAll(entry, "author").map((author) => xmlText(author, "name")),
		year: xmlText(entry, "published"),
		abstract: xmlText(entry, "summary"),
		doi: xmlText(entry, "arxiv:doi"),
		publisher: "arXiv",
		scholarly: true,
	});
}

export function pubmedMetadata(xml) {
	const article = typeof xml === "string" ? xmlText(xml, "PubmedArticle") : "";
	if (!article || !xmlText(article, "ArticleTitle")) return null;
	const date = xmlText(article, "PubDate");
	return bibliographic({
		title: xmlText(article, "ArticleTitle"),
		authorList: xmlAll(article, "Author").map((author) =>
			[xmlText(author, "ForeName") || xmlText(author, "Initials"), xmlText(author, "LastName")].filter(Boolean).join(" ")
			|| xmlText(author, "CollectiveName")),
		year: xmlText(date, "Year") || xmlText(date, "MedlineDate"),
		abstract: xmlAll(article, "AbstractText").map((part) => clean(part)).join(" "),
		doi: article.match(/<ArticleId\b[^>]*IdType="doi"[^>]*>([\s\S]*?)<\/ArticleId>/i)?.[1] ?? "",
		publisher: xmlText(article, "Title"),
		scholarly: true,
	});
}

export function semanticScholarMetadata(json) {
	const paper = object(json);
	if (!paper?.title) return null;
	return bibliographic({
		title: paper.title,
		authorList: (Array.isArray(paper.authors) ? paper.authors : []).map((author) => author?.name),
		year: paper.year,
		abstract: paper.abstract,
		doi: paper.externalIds?.DOI,
		publisher: paper.venue,
		scholarly: true,
	});
}

/** Structured scholarly APIs for DOI, arXiv, PubMed and Semantic Scholar links. */
export function structuredMetadataRequest(input) {
	const url = publicCitationUrl(input);
	if (!url) return null;
	const host = url.hostname.toLowerCase().replace(/^www\./, "");
	const path = decodeURIComponent(url.pathname);
	const doi = (host === "doi.org" || host === "dx.doi.org" ? path.slice(1) : path.match(/\/doi\/(?:abs\/|full\/|pdf\/)?(10\.\d{4,9}\/[^?#\s]+)/)?.[1])
		?.match(/^10\.\d{4,9}\/\S+$/)?.[0];
	if (doi) return { provider: "crossref", kind: "json",
		url: `https://api.crossref.org/works/${encodeURIComponent(doi)}`, parse: crossrefMetadata };
	const arxiv = host === "arxiv.org" || host === "export.arxiv.org"
		? path.match(/^\/(?:abs|pdf|html)\/((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}))(?:v\d+)?(?:\.pdf)?\/?$/i)?.[1] : null;
	if (arxiv) return { provider: "arxiv", kind: "xml",
		url: `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxiv)}`, parse: arxivMetadata };
	const pubmed = host === "pubmed.ncbi.nlm.nih.gov" ? path.match(/^\/(\d{1,9})\/?$/)?.[1]
		: host === "ncbi.nlm.nih.gov" ? path.match(/^\/pubmed\/(\d{1,9})\/?$/)?.[1] : null;
	if (pubmed) return { provider: "pubmed", kind: "xml",
		url: `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&retmode=xml&id=${pubmed}`, parse: pubmedMetadata };
	const paper = host === "semanticscholar.org" ? path.match(/^\/paper\/(?:[^/]+\/)?([0-9a-f]{40})\/?$/i)?.[1] : null;
	if (paper) return { provider: "semanticscholar", kind: "json",
		url: `https://api.semanticscholar.org/graph/v1/paper/${paper}?fields=title,authors,year,abstract,venue,externalIds`,
		parse: semanticScholarMetadata };
	return null;
}

/** A bare DOI, doi: prefix, or public http(s) URL. */
export function academicLookupUrl(value) {
	const text = typeof value === "string" ? value.trim() : "";
	const doi = text.match(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/i)?.[1];
	return publicCitationUrl(doi ? `https://doi.org/${doi}` : text);
}

function merged(primary, fallback) {
	if (!primary) return fallback;
	if (!fallback) return primary;
	const result = { ...primary };
	for (const key of ["title", "authors", "year", "abstract", "doi", "publisher"]) if (!result[key]) result[key] = fallback[key];
	if (!result.authorList.length) result.authorList = fallback.authorList;
	result.scholarly = primary.scholarly || fallback.scholarly;
	return result;
}

/** Look a paper up: structured APIs first, then the page's own meta tags. */
export async function lookupAcademicMetadata(input, { fetchResource = fetchCitationResource, html = null, signal } = {}) {
	const url = academicLookupUrl(input);
	if (!url) throw invalid("A DOI or public paper URL is required");
	let structured = null;
	const request = structuredMetadataRequest(url.href);
	if (request) {
		try {
			const response = await fetchResource(request.url, { kind: request.kind, signal });
			structured = request.parse(response?.body);
		} catch (error) {
			if (signal?.aborted) throw error;
		}
	}
	let page = null;
	if (!structured?.title || !structured.abstract || !structured.year || !structured.authorList.length) {
		try {
			const source = html ?? (await fetchResource(url.href, { kind: "html", signal }))?.html;
			page = academicMetadata(source);
		} catch (error) {
			if (signal?.aborted || !structured) throw error;
		}
	}
	const result = merged(structured, page);
	if (!result?.title) throw new EditorServiceError(404, "citation_metadata_unavailable", "No paper details found at that link");
	return { ...result, url: url.href };
}

/** Fetch HTML with a pinned, public DNS answer and a strict byte cap. */
export async function fetchCitationPage(input, options = {}) {
	return fetchCitationResource(input, options);
}

const RESOURCE_TYPES = {
	html: { accept: "text/html", type: /^text\/html\b/i, error: "Source is not a public HTML page" },
	json: { accept: "application/json", type: /^application\/(?:[\w.+-]+\+)?json\b/i, error: "Source did not return JSON" },
	xml: { accept: "application/xml, application/atom+xml, text/xml",
		type: /^(?:application\/(?:[\w.+-]+\+)?xml|text\/xml)\b/i, error: "Source did not return XML" },
};

/** Fetch a public resource (HTML, JSON or XML) through the same SSRF guards. */
export async function fetchCitationResource(input, { signal, redirects = 2, kind = "html", resolveHost = lookup,
	get = (url, options, onResponse) => (url.protocol === "https:" ? https : http).get(url, options, onResponse) } = {}) {
	const expected = RESOURCE_TYPES[kind];
	if (!expected) throw new TypeError(`Unknown citation resource kind ${kind}`);
	const url = publicCitationUrl(input);
	if (!url) throw invalid("A public source URL is required");
	const hostname = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
	const addresses = await resolveHost(hostname, { all: true });
	const selected = addresses.find((entry) => publicIp(entry.address));
	if (!selected || addresses.some((entry) => !publicIp(entry.address))) throw invalid("Source URL resolves outside the public internet");
	return new Promise((resolve, reject) => {
		const request = get(url, {
			signal, timeout: 7000, headers: { Accept: expected.accept, "User-Agent": "maggieappleton.com local editor citation lookup" },
			// Node's happy-eyeballs connect asks for every address ({ all: true }).
			lookup: (_host, options, callback) => options?.all
				? callback(null, [{ address: selected.address, family: selected.family }])
				: callback(null, selected.address, selected.family),
		}, (response) => {
			if ([301, 302, 303, 307, 308].includes(response.statusCode) && redirects > 0 && response.headers.location) {
				response.resume();
				let next;
				try { next = new URL(response.headers.location, url).href; }
				catch { reject(new Error("Source redirect URL is invalid")); return; }
				fetchCitationResource(next, { signal, redirects: redirects - 1, kind, resolveHost, get }).then(resolve, reject);
				return;
			}
			if (response.statusCode !== 200 || !expected.type.test(response.headers["content-type"] ?? "")) {
				response.resume(); reject(new Error(expected.error)); return;
			}
			const chunks = [];
			let bytes = 0;
			response.on("data", (chunk) => {
				bytes += chunk.length;
				if (bytes > MAX_PAGE_BYTES) { response.destroy(new Error("Source page is too large")); return; }
				chunks.push(chunk);
			});
			response.on("end", () => {
				const body = Buffer.concat(chunks).toString("utf8");
				resolve(kind === "html" ? { html: body, url: url.href } : { body, url: url.href });
			});
			response.on("error", reject);
		});
		request.on("timeout", () => request.destroy(new Error("Source request timed out")));
		request.on("error", reject);
	});
}

export function createCitationService({ generate, search, fetchPage = fetchCitationPage, fetchResource = null }) {
	if (typeof generate !== "function" || typeof search !== "function" || typeof fetchPage !== "function") {
		throw new TypeError("Citation service needs generate, search, and fetchPage functions");
	}
	return {
		async extract({ sentence }, { signal } = {}) {
			if (!meaningful(sentence, MAX_SENTENCE)) throw invalid("A sentence is required");
			const result = object(await generate({ kind: "extract", sentence, signal }));
			const seen = new Set();
			const claims = [];
			for (const candidate of Array.isArray(result?.claims) ? result.claims.slice(0, sentence.length) : []) {
				const { text, sourceType } = candidate ?? {};
				if (!meaningful(text, MAX_CLAIM) || !meaningful(sourceType, 100) || seen.has(text)) continue;
				const start = sentence.indexOf(text);
				if (start < 0 || sentence.indexOf(text, start + 1) >= 0) continue;
				if (candidate.start != null && candidate.start !== start) continue;
				if (candidate.end != null && candidate.end !== start + text.length) continue;
				claims.push({ text, start, end: start + text.length, sourceType: sourceType.trim() });
				seen.add(text);
			}
			return { sentence, claims };
		},
		async findSources({ claim, sourceType }, { signal } = {}) {
			if (!meaningful(claim, MAX_CLAIM) || !meaningful(sourceType, 100)) throw invalid("A claim and source type are required");
			const discovered = await search({ claim, sourceType, signal });
			const candidates = Array.isArray(discovered) ? discovered : object(discovered)?.urls;
			const unique = new Set();
			const sources = [];
			for (const candidate of Array.isArray(candidates) ? candidates.slice(0, 12) : []) {
				const url = publicCitationUrl(typeof candidate === "string" ? candidate : candidate?.url);
				if (!url || unique.has(url.href)) continue;
				unique.add(url.href);
				if (unique.size > MAX_CANDIDATES) break;
				try {
					const fetched = await fetchPage(url.href, { signal });
					const finalUrl = publicCitationUrl(fetched?.url ?? url.href);
					if (!finalUrl) continue;
					const { title, publisher, text } = pageContent(fetched?.html);
					if (!text) continue;
					const assessment = object(await generate({ kind: "assess", claim, sourceType, pageText: text, signal }));
					const match = assessment?.match;
					const passage = assessment?.passage;
					if (!["supported", "uncertain"].includes(match) || !meaningful(passage, 1000) || !text.includes(passage)) continue;
					let academic = academicMetadata(fetched.html);
					if (fetchResource && structuredMetadataRequest(finalUrl.href)) {
						try { academic = await lookupAcademicMetadata(finalUrl.href, { fetchResource, html: fetched.html, signal }); }
						catch (error) { if (signal?.aborted) throw error; }
					}
					sources.push({ title: title || finalUrl.hostname, publisher: publisher || finalUrl.hostname,
						url: finalUrl.href, passage, match,
						...(academic.title && (academic.scholarly || academic.authors || academic.year) ? { academic: { title: academic.title, authors: academic.authors,
							authorList: academic.authorList, year: academic.year, abstract: academic.abstract,
							doi: academic.doi, scholarly: academic.scholarly } } : {}) });
					if (sources.length === 2) break;
				} catch (error) {
					if (signal?.aborted) throw error;
					// A failed candidate should not hide other reachable sources.
				}
			}
			return { sources };
		},
	};
}
