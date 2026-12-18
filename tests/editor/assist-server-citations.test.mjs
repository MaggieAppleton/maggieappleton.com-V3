import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";

import {
	academicLookupUrl, academicMetadata, arxivMetadata, createCitationService, crossrefMetadata, fetchCitationPage,
	fetchCitationResource, ipv6Groups, lookupAcademicMetadata, publicCitationUrl, pubmedMetadata, structuredMetadataRequest,
} from "../../src/editor/assist/server/citations.mjs";
import { ALL, citationGenerationRequest, citationSearchRequest, discoveryUrls } from "../../src/editor/assist/routes/citations.js";

const sentence = "In 2020, the town had 4,000 residents, and its river flooded twice.";

test("citation JSON responses include the required JSON instruction in the input", () => {
	for (const input of [
		{ kind: "extract", sentence },
		{ kind: "assess", claim: "the town had 4,000 residents", sourceType: "census", pageText: "Town census data." },
	]) {
		const request = citationGenerationRequest(input, "test-model", {});
		assert.equal(request.text.format.type, "json_object");
		assert.match(request.input, /\bjson\b/i);
		assert.deepEqual(request.reasoning, { effort: "low" });
	}
	assert.deepEqual(citationGenerationRequest({ kind: "extract", sentence }, "test-model",
		{ OPENAI_REASONING_EFFORT: "high" }).reasoning, { effort: "high" });
	assert.deepEqual(citationSearchRequest({ claim: "a claim", sourceType: "census" }, "test-model", {}).reasoning,
		{ effort: "low" });
});

test("extract accepts distinct exact claims and rejects invented or ambiguous quotes", async () => {
	let searched = false;
	const service = createCitationService({
		generate: async () => ({ claims: [
			{ text: "the town had 4,000 residents", sourceType: "census" },
			{ text: "its river flooded twice", sourceType: "local records" },
			{ text: "the town had 5,000 residents", sourceType: "census" },
			{ text: "the town had 4,000 residents", sourceType: "census" },
		] }),
		search: async () => { searched = true; return []; },
		fetchPage: async () => { throw new Error("Unexpected fetch"); },
	});
	assert.deepEqual(await service.extract({ sentence }), { sentence, claims: [
		{ text: "the town had 4,000 residents", start: 9, end: 37, sourceType: "census" },
		{ text: "its river flooded twice", start: 43, end: 66, sourceType: "local records" },
	] });
	assert.equal(searched, false);
	const repeated = createCitationService({ generate: async () => ({ claims: [
		{ text: "many", sourceType: "study" },
	] }), search: async () => [], fetchPage: async () => "" });
	assert.deepEqual((await repeated.extract({ sentence: "many say many things." })).claims, []);
});

test("extract retains more than five distinct claims", async () => {
	const parts = ["A rose", "B lily", "C oak", "D pine", "E fern", "F moss"];
	const longSentence = `${parts.join(", ")}.`;
	const service = createCitationService({
		generate: async () => ({ claims: parts.map((text) => ({ text, sourceType: "field record" })) }),
		search: async () => [], fetchPage: async () => "",
	});
	const result = await service.extract({ sentence: longSentence });
	assert.deepEqual(result.claims.map((claim) => claim.text), parts);
});

test("search discovers URLs and only admits exact passages from fetched pages", async () => {
	const calls = [];
	const service = createCitationService({
		generate: async ({ kind, pageText, claim }) => {
			assert.equal(kind, "assess");
			assert.equal(claim, "the town had 4,000 residents");
			if (pageText.includes("Census data")) return { match: "supported", passage: "The town had 4,000 residents in 2020." };
			if (pageText.includes("Estimate")) return { match: "uncertain", passage: "Estimate: roughly 4,000 people lived there." };
			return { match: "unsupported", passage: "No relevant evidence." };
		},
		search: async (input) => { calls.push(input); return [
			"https://census.example/data", "https://local.example/report",
			"https://irrelevant.example/page", "http://localhost/private",
		]; },
		fetchPage: async (url) => {
			calls.push(url);
			if (url.includes("census")) return { html: '<html><title>Town census</title><meta property="og:site_name" content="Census Office"><body>Census data. The town had 4,000 residents in 2020.</body></html>' };
			if (url.includes("local")) return { html: "<title>Local report</title><p>Estimate: roughly 4,000 people lived there.</p>" };
			return { html: "<title>Other</title><p>No relevant evidence.</p>" };
		},
	});
	assert.deepEqual(await service.findSources({ claim: "the town had 4,000 residents", sourceType: "census" }), { sources: [
		{ title: "Town census", publisher: "Census Office", url: "https://census.example/data", passage: "The town had 4,000 residents in 2020.", match: "supported" },
		{ title: "Local report", publisher: "local.example", url: "https://local.example/report", passage: "Estimate: roughly 4,000 people lived there.", match: "uncertain" },
	] });
	assert.equal(calls[0].claim, "the town had 4,000 residents");
	assert.ok(!calls.includes("http://localhost/private"));
});

test("search rejects model-only evidence, unsafe URLs, and inaccessible pages", async () => {
	const fetched = [];
	const service = createCitationService({
		generate: async () => ({ match: "supported", passage: "An invented supporting sentence." }),
		search: async () => ["http://127.0.0.1/secret", "file:///etc/passwd", "https://safe.example/one", "https://safe.example/two"],
		fetchPage: async (url) => {
			fetched.push(url);
			if (url.endsWith("two")) throw new Error("Could not fetch");
			return { html: "<title>Actual page</title><p>Unrelated text.</p>" };
		},
	});
	assert.deepEqual(await service.findSources({ claim: "a claim", sourceType: "study" }), { sources: [] });
	assert.deepEqual(fetched, ["https://safe.example/one", "https://safe.example/two"]);
});

test("discovery requires a real Responses web search call", () => {
	const message = { type: "message", content: [{ annotations: [{ url: "https://journal.example/study" }] }] };
	assert.deepEqual(discoveryUrls({ output_text: '{"urls":["https://invented.example/"]}', output: [message] }), []);
	assert.deepEqual(discoveryUrls({ output_text: '{"urls":["https://journal.example/study"]}', output: [
		{ type: "web_search_call", status: "completed", action: { type: "search", sources: [{ url: "https://archive.example/source" }] } }, message,
	] }), ["https://archive.example/source"]);
});

test("public source URL validation excludes local and non-web targets", () => {
	for (const url of ["http://127.0.0.1/x", "http://10.0.0.5/x", "http://192.168.0.2/x",
		"http://192.0.2.1/x", "https://example.com:8080/x", "http://localhost/x",
		"https://user:password@example.com/x", "file:///etc/passwd"]) {
		assert.equal(publicCitationUrl(url), null, url);
	}
	assert.equal(publicCitationUrl("https://example.com/path")?.href, "https://example.com/path");
	assert.equal(publicCitationUrl("https://[2606:4700:4700::1111]/path")?.href,
		"https://[2606:4700:4700::1111]/path");
});

test("malformed redirect location rejects the page fetch without an uncaught callback error", async () => {
	const get = (_url, _options, onResponse) => {
		const request = new EventEmitter();
		setImmediate(() => onResponse({ statusCode: 302, headers: { location: "http://[" }, resume() {} }));
		return request;
	};
	await assert.rejects(fetchCitationPage("https://example.com/source", {
		resolveHost: async () => [{ address: "1.1.1.1", family: 4 }], get,
	}), /redirect/i);
});

test("citation route applies local auth and rejects unknown actions before contacting OpenAI", async () => {
	const previousOrigin = process.env.LOCAL_WRITING_EDITOR_ORIGIN;
	const previousToken = process.env.LOCAL_WRITING_EDITOR_TOKEN;
	process.env.LOCAL_WRITING_EDITOR_ORIGIN = "http://127.0.0.1:4321";
	process.env.LOCAL_WRITING_EDITOR_TOKEN = "secret";
	try {
		function request(token, body) {
			return new Request("http://127.0.0.1:4321/_editor/api/assist/citations", {
				method: "POST", headers: { Origin: "http://127.0.0.1:4321", "Content-Type": "application/json",
					"X-Local-Editor-Token": token }, body: JSON.stringify(body),
			});
		}
		const denied = await ALL({ request: request("wrong", { action: "extract", sentence }) });
		assert.equal(denied.status, 403);
		const invalid = await ALL({ request: request("secret", { action: "unknown" }) });
		assert.equal(invalid.status, 400);
		assert.equal((await invalid.json()).error.code, "invalid_citation_request");
	} finally {
		if (previousOrigin == null) delete process.env.LOCAL_WRITING_EDITOR_ORIGIN;
		else process.env.LOCAL_WRITING_EDITOR_ORIGIN = previousOrigin;
		if (previousToken == null) delete process.env.LOCAL_WRITING_EDITOR_TOKEN;
		else process.env.LOCAL_WRITING_EDITOR_TOKEN = previousToken;
	}
});

const scholarHtml = `<html><head><title>Models of sustained attention - ScienceDirect</title>
<meta name="citation_title" content="Models of sustained attention">
<meta name="citation_author" content="Esterman, Michael">
<meta name="citation_author" content="Rothlein, David">
<meta name="citation_publication_date" content="2019/10/01">
<meta name="citation_doi" content="10.1016/j.copsyc.2019.03.005">
<meta name="citation_journal_title" content="Current Opinion in Psychology">
<meta name="description" content="Sustained attention &amp; its &quot;fluctuations&quot; over time.">
</head><body>Sustained attention fluctuates with arousal and motivation.</body></html>`;

test("page metadata reads Highwire citation tags before Dublin Core, Open Graph and <title>", () => {
	assert.deepEqual(academicMetadata(scholarHtml), {
		title: "Models of sustained attention", authors: "Michael Esterman and David Rothlein",
		authorList: ["Michael Esterman", "David Rothlein"], year: "2019",
		abstract: 'Sustained attention & its "fluctuations" over time.', doi: "10.1016/j.copsyc.2019.03.005",
		publisher: "Current Opinion in Psychology", scholarly: true,
	});
	const dublin = academicMetadata(`<title>Ignored</title><meta name="DC.title" content="Dublin title">
		<meta name="DC.creator" content="Ada Lovelace"><meta name="DC.creator" content="Charles Babbage">
		<meta name="DC.date" content="1843-09-01"><meta property="og:description" content="Notes on the engine.">`);
	assert.equal(dublin.title, "Dublin title");
	assert.equal(dublin.authors, "Ada Lovelace and Charles Babbage");
	assert.equal(dublin.year, "1843");
	assert.equal(dublin.abstract, "Notes on the engine.");
	assert.equal(dublin.scholarly, true);
	const blog = academicMetadata(`<title>A blog post</title><meta property="og:title" content="Blog title">
		<meta name="author" content="Some Writer"><meta property="article:published_time" content="2024-05-01T10:00:00Z">`);
	assert.deepEqual([blog.title, blog.authors, blog.year, blog.scholarly], ["Blog title", "Some Writer", "2024", false]);
	assert.equal(academicMetadata(`<title>Only a &amp; title</title>`).title, "Only a & title");
});

test("structured APIs are chosen for DOI, arXiv, PubMed and Semantic Scholar links only", () => {
	const request = (url) => structuredMetadataRequest(url);
	assert.equal(request("https://doi.org/10.1016/j.copsyc.2019.03.005").url,
		"https://api.crossref.org/works/10.1016%2Fj.copsyc.2019.03.005");
	assert.equal(request("https://www.pnas.org/doi/10.1073/pnas.1102001108").provider, "crossref");
	assert.equal(request("https://arxiv.org/abs/2404.04516v2").url, "https://export.arxiv.org/api/query?id_list=2404.04516");
	assert.equal(request("https://arxiv.org/pdf/2404.04516.pdf").provider, "arxiv");
	assert.equal(request("https://pubmed.ncbi.nlm.nih.gov/18310375/").url,
		"https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&retmode=xml&id=18310375");
	assert.equal(request("https://www.semanticscholar.org/paper/Benefits-A/cc9eca306e813fd0bd2f0e3fc3da283c069aa0f9").provider,
		"semanticscholar");
	assert.equal(request("https://example.com/blog/post"), null);
	assert.equal(request("http://127.0.0.1/doi/10.1000/x"), null, "local hosts never reach a structured API");
	assert.equal(academicLookupUrl("10.1016/j.copsyc.2019.03.005").href, "https://doi.org/10.1016/j.copsyc.2019.03.005");
	assert.equal(academicLookupUrl("doi:10.1073/pnas.1102001108").href, "https://doi.org/10.1073/pnas.1102001108");
	assert.equal(academicLookupUrl("http://localhost/paper"), null);
});

test("Crossref, arXiv and PubMed responses become clean bibliographic metadata", () => {
	const crossref = crossrefMetadata(JSON.stringify({ message: {
		title: ["Models of <i>sustained</i> attention"], author: [{ given: "Michael", family: "Esterman" }, { given: "David", family: "Rothlein" }],
		issued: { "date-parts": [[2019, 10]] }, abstract: "<jats:p>Sustained attention is fundamental.</jats:p>",
		DOI: "10.1016/j.copsyc.2019.03.005", "container-title": ["Current Opinion in Psychology"],
	} }));
	assert.deepEqual([crossref.title, crossref.authors, crossref.year, crossref.abstract],
		["Models of sustained attention", "Michael Esterman and David Rothlein", "2019", "Sustained attention is fundamental."]);
	const arxiv = arxivMetadata(`<feed><entry><title>Language Models as Critical Thinking Tools:
		A Case Study of Philosophers</title><published>2024-04-06T00:00:00Z</published>
		<summary>Current work in language models helps us speed up thinking.</summary>
		<author><name>Andre Ye</name></author><author><name>Jared Moore</name></author></entry></feed>`);
	assert.deepEqual([arxiv.title, arxiv.authors, arxiv.year],
		["Language Models as Critical Thinking Tools: A Case Study of Philosophers", "Andre Ye and Jared Moore", "2024"]);
	const pubmed = pubmedMetadata(`<PubmedArticleSet><PubmedArticle><Article><Journal><Title>Obstetrics and gynecology</Title>
		<JournalIssue><PubDate><Year>2008</Year></PubDate></JournalIssue></Journal>
		<ArticleTitle>Miscarriage risk for asymptomatic women after a normal first-trimester prenatal visit.</ArticleTitle>
		<Abstract><AbstractText Label="OBJECTIVE">To estimate the risk.</AbstractText><AbstractText>Methods follow.</AbstractText></Abstract>
		<AuthorList><Author><LastName>Tong</LastName><ForeName>Stephen</ForeName></Author><Author><LastName>Kaur</LastName><ForeName>Anupinder</ForeName></Author>
		<Author><LastName>Walker</LastName><ForeName>Susan P</ForeName></Author><Author><LastName>Bryant</LastName><ForeName>Valerie</ForeName></Author>
		<Author><LastName>Onwude</LastName><ForeName>Joseph L</ForeName></Author></AuthorList></Article></PubmedArticle></PubmedArticleSet>`);
	assert.deepEqual([pubmed.title, pubmed.authors, pubmed.year, pubmed.abstract], [
		"Miscarriage risk for asymptomatic women after a normal first-trimester prenatal visit",
		"Stephen Tong, Anupinder Kaur, et al.", "2008", "To estimate the risk. Methods follow."]);
});

test("metadata lookup prefers structured APIs, fills gaps from page tags, and reports missing papers", async () => {
	const requested = [];
	const fetchResource = async (url, { kind }) => {
		requested.push([kind, url]);
		if (url.startsWith("https://api.crossref.org/")) return { body: JSON.stringify({ message: {
			title: ["Models of sustained attention"], author: [{ given: "Michael", family: "Esterman" }],
			issued: { "date-parts": [[2019]] } } }) };
		if (url.startsWith("https://doi.org/")) return { html: scholarHtml };
		throw new Error("Unexpected");
	};
	const result = await lookupAcademicMetadata("10.1016/j.copsyc.2019.03.005", { fetchResource });
	assert.equal(result.url, "https://doi.org/10.1016/j.copsyc.2019.03.005");
	assert.equal(result.authors, "Michael Esterman");
	assert.equal(result.abstract, 'Sustained attention & its "fluctuations" over time.', "the page supplies the missing abstract");
	assert.deepEqual(requested.map(([kind]) => kind), ["json", "html"]);
	await assert.rejects(lookupAcademicMetadata("http://10.0.0.1/paper", { fetchResource }), /DOI or public paper URL/);
	await assert.rejects(lookupAcademicMetadata("https://example.com/empty", {
		fetchResource: async () => ({ html: "<p>nothing</p>" }) }), /No paper details/);
});

test("found sources carry academic metadata for the Academic Reference form", async () => {
	const service = createCitationService({
		generate: async () => ({ match: "supported", passage: "Sustained attention fluctuates with arousal and motivation." }),
		search: async () => ["https://www.sciencedirect.com/science/article/pii/S2352250X18302227"],
		fetchPage: async (url) => ({ html: scholarHtml, url }),
	});
	const { sources: [source] } = await service.findSources({ claim: "attention fluctuates", sourceType: "review" });
	assert.deepEqual(source.academic, { title: "Models of sustained attention", authors: "Michael Esterman and David Rothlein",
		authorList: ["Michael Esterman", "David Rothlein"], year: "2019",
		abstract: 'Sustained attention & its "fluctuations" over time.', doi: "10.1016/j.copsyc.2019.03.005", scholarly: true });
});

test("resource fetches keep the SSRF guards and check the expected content type", async () => {
	await assert.rejects(fetchCitationResource("http://127.0.0.1/api", { kind: "json" }), /public source URL/);
	await assert.rejects(fetchCitationResource("https://api.example/x", { kind: "json",
		resolveHost: async () => [{ address: "10.0.0.2", family: 4 }] }), /outside the public internet/);
	const get = (_url, options, onResponse) => {
		const request = new EventEmitter();
		setImmediate(() => {
			const response = new EventEmitter();
			Object.assign(response, { statusCode: 200, headers: { "content-type": "application/json; charset=utf-8" }, resume() {} });
			onResponse(response);
			response.emit("data", Buffer.from('{"ok":true}'));
			response.emit("end");
		});
		// The pinned lookup answers Node's all-addresses form too.
		options.lookup("api.example", { all: true }, (error, addresses) => {
			assert.equal(error, null);
			assert.deepEqual(addresses, [{ address: "1.1.1.1", family: 4 }]);
		});
		return request;
	};
	const resolveHost = async () => [{ address: "1.1.1.1", family: 4 }];
	assert.deepEqual(await fetchCitationResource("https://api.example/x", { kind: "json", resolveHost, get }),
		{ body: '{"ok":true}', url: "https://api.example/x" });
	await assert.rejects(fetchCitationResource("https://api.example/x", { kind: "html", resolveHost, get }), /not a public HTML page/);
});

test("IPv6 sources must be global unicast outside the special-use blocks", async () => {
	assert.deepEqual(ipv6Groups("2001:db8::1"), [0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
	assert.deepEqual(ipv6Groups("::ffff:10.0.0.1"), [0, 0, 0, 0, 0, 0xffff, 0x0a00, 1]);
	assert.equal(ipv6Groups("1::2::3"), null);
	assert.equal(ipv6Groups("2001:db8:0:0:0:0:0:0:1"), null);
	const blocked = ["2001::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:2::1", "2001:2:0:ffff::1",
		"2001:10::1", "2001:1f::1", "2001:20::1", "2001:2f:ffff::1", "2001:db8::1", "2001:0db8:85a3::8a2e:370:7334",
		"2002:0a00:0001::1", "2002::1", "3fff::1", "3fff:0fff::1", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "64:ff9b::a00:1"];
	for (const address of blocked) {
		assert.equal(publicCitationUrl(`https://[${address}]/x`), null, address);
		await assert.rejects(fetchCitationResource("https://paper.example/x", {
			resolveHost: async () => [{ address, family: 6 }] }), /outside the public internet/, address);
	}
	for (const address of ["2606:4700:4700::1111", "2a00:1450:4009:81f::200e", "2001:4860:4860::8888", "3fff:1000::1"]) {
		assert.ok(publicCitationUrl(`https://[${address}]/x`), address);
	}
});

function stalledGet({ headers = false } = {}) {
	const destroyed = [];
	const get = (_url, options, onResponse) => {
		const request = new EventEmitter();
		request.destroy = () => destroyed.push("request");
		if (headers) setImmediate(() => {
			const response = new EventEmitter();
			Object.assign(response, { statusCode: 200, headers: { "content-type": "text/html" }, resume() {},
				destroy() { destroyed.push("response"); } });
			onResponse(response);
			response.emit("data", Buffer.from("<html>partial"));
			// …and the body never finishes.
		});
		return request;
	};
	return { get, destroyed };
}

test("one deadline covers DNS, headers and a body that never finishes", async () => {
	const resolveHost = async () => [{ address: "1.1.1.1", family: 4 }];
	await assert.rejects(fetchCitationResource("https://slow-dns.example/x", {
		deadlineMs: 30, resolveHost: () => new Promise(() => {}) }), /timed out/);
	const silent = stalledGet();
	await assert.rejects(fetchCitationResource("https://slow.example/x", { deadlineMs: 30, resolveHost, get: silent.get }), /timed out/);
	assert.deepEqual(silent.destroyed, ["request"]);
	const trickle = stalledGet({ headers: true });
	await assert.rejects(fetchCitationResource("https://slow.example/x", { deadlineMs: 50, resolveHost, get: trickle.get }), /timed out/);
	assert.deepEqual(trickle.destroyed.sort(), ["request", "response"]);
	// The caller's own abort still wins before the deadline.
	const controller = new AbortController();
	const pending = fetchCitationResource("https://slow.example/x", { signal: controller.signal, deadlineMs: 5_000,
		resolveHost, get: stalledGet().get });
	setTimeout(() => controller.abort(new Error("Caller cancelled")), 10);
	await assert.rejects(pending, /Caller cancelled/);
});

test("rejected and redirect responses are destroyed, not drained past the deadline", async () => {
	const resolveHost = async () => [{ address: "1.1.1.1", family: 4 }];
	function trickling(statusCode, headers) {
		const destroyed = [];
		const get = (url, _options, onResponse) => {
			const request = new EventEmitter();
			request.destroy = () => destroyed.push(`request ${url.pathname}`);
			setImmediate(() => {
				const response = new EventEmitter();
				Object.assign(response, { statusCode: url.pathname === "/final" ? 200 : statusCode,
					headers: url.pathname === "/final" ? { "content-type": "text/html" } : headers,
					resume() { destroyed.push("resumed"); }, destroy() { destroyed.push(`response ${url.pathname}`); } });
				onResponse(response);
				if (url.pathname === "/final") { response.emit("data", Buffer.from("<p>ok</p>")); response.emit("end"); }
			});
			return request;
		};
		return { get, destroyed };
	}
	for (const [statusCode, headers] of [[404, { "content-type": "text/html" }], [200, { "content-type": "application/pdf" }]]) {
		const { get, destroyed } = trickling(statusCode, headers);
		await assert.rejects(fetchCitationResource("https://paper.example/start", { resolveHost, get }));
		assert.deepEqual(destroyed, ["response /start"], `${statusCode} ${headers["content-type"]}`);
	}
	const redirect = trickling(302, { location: "/final" });
	assert.deepEqual(await fetchCitationResource("https://paper.example/start", { resolveHost, get: redirect.get }),
		{ html: "<p>ok</p>", url: "https://paper.example/final" });
	assert.deepEqual(redirect.destroyed, ["response /start"]);
});
