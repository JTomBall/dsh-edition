'use strict';

/**
 * Textbook-Grounded Lecture Note Synthesizer
 * - Live chunk analysis: aligns Japanese transcript to matched textbook pages, extracts ONLY teacher extras, exam alerts & key Japanese terms
 * - "Confused" instant rescue: explains the last ~90s of Japanese lecture in plain Chinese anchored to textbook content
 * - Blackboard photo OCR & integration via GLM-4V
 * - End-of-class full Markdown + print-ready HTML study guide synthesizer
 */

const path = require('node:path');
const { fixAccountingHomophones, verifyLectureTermsBeforePdf } = require('./accounting_term_verifier');

function formatRelTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatTextbookSnippet(matchedPages) {
  if (!Array.isArray(matchedPages) || !matchedPages.length) {
    return '（未提供课本或本段未匹配到特定页码）';
  }
  return matchedPages
    .map((p) => {
      const loc = [p.subBook, p.chapter, `P.${p.page}`].filter(Boolean).join(' · ');
      return `--- ${loc}（${p.heading || 'P.' + p.page}）---\n${String(p.text || '').slice(0, 1400)}`;
    })
    .join('\n\n');
}

function createNoteSynthesizer({ aiService }) {
  async function analyzeChunk({
    bookTitle = '',
    matchedPages = [],
    recentTranscripts = [],
    transcript = '',
    elapsedSec = 0,
  }) {
    const cleanTx = fixAccountingHomophones(String(transcript || '').trim());
    if (!cleanTx) {
      return { ok: true, skipped: true, reason: 'empty-transcript' };
    }

    const recentText = recentTranscripts.slice(-2).map((t) => fixAccountingHomophones(t.text)).filter(Boolean).join('\n');
    const textbookCtx = formatTextbookSnippet(matchedPages);
    const fallbackPage = matchedPages.length ? matchedPages[0].page : 0;

    const systemPrompt = [
      '你是一名精通日本大学/专门学校课堂教学的双语学术助教（日语授课 → 中文精炼笔记）。',
      '学生已通过 JLPT N1，日语水平很高，完全不需要基础日语教学！',
      '核心原则：',
      '1. 学生手头已经有课本，绝不要大段复述课本原文！书上已有的内容只用一句话标明「见 P.XX」带过。',
      '2. 重点提炼「老师口头补充的例子、通俗理解、推导逻辑、易错提醒」以及「考试重点/作业/截止时间」（例如听到 テストに出る、大事、重要、線引いて、レポート、来週まで 等）。',
      '3. 严禁在 vocab 中列出任何日常日语、通用汉字词或 JLPT N1 及以下普通日语词汇（例如 振り返る、確認、目標、復習、試験、合格、時間配分 等一律禁止收录！）。vocab 仅限真正高门槛的专业会计/税法/学科专有名词或准则术语（如 正規の簿記の原則、繰延税金資産、減損会計、圧縮記帳 等）；若本段无真正专业术语，vocab 必须返回空数组 []。',
      '4. 如果这一段纯属课堂杂音、点名、寒暄闲聊或无实质知识，将 status 设为 "chitchat"。',
      '5. 注意日本税理士簿记/财表课堂常见的同音语音识别错字，必须自动纠正为标准会计术语：如「前T/B（決算整理前残高試算表，非全TB）」「後T/B（決算整理後残高試算表，非5TB）」「精算表（非生産表）」「勘定復元（非環状復元）」「期首/期中/期末（非機種/機中/機末）」「売上原価（非売上減価）」「簿記論（非募金論）」。',
      '6. 严格只输出合法 JSON，不要附带任何 Markdown 说明文字。',
    ].join('\n');

    const userPrompt = [
      `课程/课本：${bookTitle || '未指定课本'}（当前时间 ${formatRelTime(elapsedSec)}）`,
      '',
      '【匹配到的课本参考页】',
      textbookCtx,
      '',
      recentText ? `【前1分钟上下文（仅供衔接，不必重复整理）】\n${recentText}\n` : '',
      `【本段老师日语原话】\n${cleanTx}`,
      '',
      '请返回严格 JSON：',
      '{',
      `  "status": "ok" | "chitchat",`,
      `  "page": ${fallbackPage || 'null'},`,
      '  "section": "当前小节主题（中文+日文关键词，15字内）",',
      '  "textbookRef": "书上已写的内容一句话带过（如：见P.32 XX定义），若完全是课外补充则留空",',
      '  "teacherExtras": ["老师口头补充的干货/例子/大白话解释（每条精炼中文，1-3条）"],',
      '  "examAlerts": ["捕捉到的考点/强调/作业/日期提醒（没有则空数组 []）"],',
      '  "vocab": [{"jp": "纯专业会计/税法术语（禁止N1及以下普通日语词，无则[]）", "reading": "专业词读音", "zh": "专业释义"}]',
      '}',
    ].join('\n');

    const res = await aiService.completeJson({
      systemPrompt,
      prompt: userPrompt,
      maxTokens: 700,
      temperature: 0.25,
      timeoutMs: 35000,
    });

    if (!res.ok || !res.json || typeof res.json !== 'object') {
      // Graceful fallback so user still sees the raw Japanese transcript even if JSON parsing fails
      return {
        ok: true,
        fallback: true,
        status: 'ok',
        page: fallbackPage || null,
        section: matchedPages[0] ? matchedPages[0].heading : `片段 ${formatRelTime(elapsedSec)}`,
        textbookRef: fallbackPage ? `参考课本 P.${fallbackPage}` : '',
        teacherExtras: [cleanTx],
        examAlerts: [],
        vocab: [],
      };
    }

    const j = res.json;
    return {
      ok: true,
      status: j.status === 'chitchat' ? 'chitchat' : 'ok',
      page: Number(j.page) || fallbackPage || null,
      section: fixAccountingHomophones(String(j.section || '').trim()),
      textbookRef: fixAccountingHomophones(String(j.textbookRef || '').trim()),
      teacherExtras: Array.isArray(j.teacherExtras) ? j.teacherExtras.map((x) => fixAccountingHomophones(String(x || '').trim())).filter(Boolean) : [],
      examAlerts: Array.isArray(j.examAlerts) ? j.examAlerts.map((x) => fixAccountingHomophones(String(x || '').trim())).filter(Boolean) : [],
      vocab: Array.isArray(j.vocab)
        ? j.vocab
            .filter((v) => v && v.jp)
            .slice(0, 6)
            .map((v) => ({
              jp: fixAccountingHomophones(String(v.jp || '').trim()),
              reading: String(v.reading || '').trim(),
              zh: fixAccountingHomophones(String(v.zh || '').trim()),
            }))
        : [],
    };
  }

  async function explainConfused({ bookTitle = '', matchedPages = [], recentTranscripts = [], question = '' }) {
    const joined = recentTranscripts.map((t) => `[${formatRelTime(t.elapsedSec)}] ${t.text}`).join('\n');
    const textbookCtx = formatTextbookSnippet(matchedPages);

    const prompt = [
      `学生在全日语课堂（${bookTitle || '课堂'}）上刚刚按了「没听懂」急救按钮！（学生已通过 JLPT N1，无需解释普通日语词汇）`,
      question ? `学生追问：${question}` : '',
      '',
      '【对应课本页】',
      textbookCtx,
      '',
      '【最近 1~2 分钟老师原话】',
      joined || '（暂无语音转写）',
      '',
      '请用**极其通俗、一眼看懂的中文**直接帮学生救场（控制在 250 字以内）：',
      '1. 一句话点破：老师刚才到底在讲什么核心专业逻辑？',
      '2. 结合课本对应页（如有真实页码标出 P.XX），用大白话讲透会计/税法逻辑或举个实务类比；',
      '3. 仅在涉及生僻专业术语时点明其专业含义，不解释普通日语词。',
    ].filter(Boolean).join('\n');

    const res = await aiService.complete({
      systemPrompt: '你是课堂实时救场助教，语言极度清晰、直白、有条理，让学生扫一眼 5 秒内就能重新跟上老师进度。',
      prompt,
      maxTokens: 550,
      temperature: 0.35,
      timeoutMs: 30000,
    });
    return {
      ok: Boolean(res.ok),
      explanation: res.ok ? res.text : '暂时无法生成解析，请稍后重试。',
      page: matchedPages[0] ? matchedPages[0].page : null,
      error: res.error || '',
    };
  }

  async function analyzeBlackboard({ imageBase64, bookTitle = '', matchedPages = [], note = '' }) {
    const pageHint = matchedPages.length
      ? `当前课本参考：P.${matchedPages[0].page}（${matchedPages[0].heading || ''}）`
      : '';
    const prompt = [
      `这是日本课堂（${bookTitle || '日语课'}）上学生拍的黑板/白板/PPT 照片。${pageHint}`,
      note ? `学生备注：${note}` : '',
      '请完成两件事（简洁中文+保留日语原词/公式）：',
      '1. 准确抄录板书上的核心日语文字、公式、箭头逻辑或图表关系；',
      '2. 用 2~3 句中文总结这块板书最核心的考点或结论。',
    ].filter(Boolean).join('\n');

    const res = await aiService.vision({
      imageBase64,
      prompt,
      maxTokens: 700,
      timeoutMs: 45000,
    });
    return {
      ok: Boolean(res.ok),
      summary: res.ok ? res.text : '板书图片已保存（视觉识别暂不可用）。',
      error: res.error || '',
    };
  }

  function renderMarkdownBodyHtml(mdText) {
    const lines = String(mdText || '').split(/\r?\n/);
    const out = [];
    let inUl = false;
    let inOl = false;
    let inTable = false;
    let tableRows = [];

    const closeLists = () => {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
    };
    const flushTable = () => {
      if (!inTable) return;
      if (tableRows.length >= 2) {
        const header = tableRows[0];
        const body = tableRows.slice(2);
        out.push('<table><thead><tr>' + header.map((c) => `<th>${inlineFmt(c)}</th>`).join('') + '</tr></thead><tbody>');
        for (const r of body) {
          out.push('<tr>' + r.map((c) => `<td>${inlineFmt(c)}</td>`).join('') + '</tr>');
        }
        out.push('</tbody></table>');
      }
      inTable = false;
      tableRows = [];
    };
    const inlineFmt = (s) => escapeHtml(s)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const trimmed = line.trim();
      if (!trimmed) {
        closeLists();
        flushTable();
        continue;
      }
      if (/^\|.*\|$/.test(trimmed)) {
        closeLists();
        inTable = true;
        const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
        tableRows.push(cells);
        continue;
      }
      flushTable();
      if (/^---+$/.test(trimmed)) {
        closeLists();
        out.push('<hr />');
        continue;
      }
      const h1 = trimmed.match(/^#\s+(.+)/);
      if (h1) { closeLists(); out.push(`<h1>${inlineFmt(h1[1])}</h1>`); continue; }
      const h2 = trimmed.match(/^##\s+(.+)/);
      if (h2) { closeLists(); out.push(`<h2>${inlineFmt(h2[1])}</h2>`); continue; }
      const h3 = trimmed.match(/^###\s+(.+)/);
      if (h3) { closeLists(); out.push(`<h3>${inlineFmt(h3[1])}</h3>`); continue; }
      const bq = trimmed.match(/^>\s*(.+)/);
      if (bq) { closeLists(); out.push(`<blockquote>${inlineFmt(bq[1])}</blockquote>`); continue; }
      const ul = trimmed.match(/^[-*•]\s+(.+)/);
      if (ul) {
        if (inOl) { out.push('</ol>'); inOl = false; }
        if (!inUl) { out.push('<ul>'); inUl = true; }
        out.push(`<li>${inlineFmt(ul[1])}</li>`);
        continue;
      }
      const ol = trimmed.match(/^\d+[.)]\s+(.+)/);
      if (ol) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        if (!inOl) { out.push('<ol>'); inOl = true; }
        out.push(`<li>${inlineFmt(ol[1])}</li>`);
        continue;
      }
      closeLists();
      out.push(`<p>${inlineFmt(trimmed)}</p>`);
    }
    closeLists();
    flushTable();
    return out.join('\n');
  }

  async function synthesizeFinalNotes({ session, book, pageSnapshots = [] }) {
    const entries = (session.entries || []).filter((e) => e.status !== 'chitchat');
    const confusedList = session.confused || [];
    const boards = session.boards || [];
    const sanePage = (p) => {
      const n = Number(p || 0);
      return Number.isFinite(n) && n >= 1 && n <= 400 ? n : null;
    };
    const pagesCovered = [...new Set(entries.map((e) => sanePage(e.page)).filter(Boolean))].sort((a, b) => a - b);
    const hasRealPages = pagesCovered.length > 0;
    const pageRange = hasRealPages
      ? (pagesCovered.length === 1 ? `P.${pagesCovered[0]}` : `P.${pagesCovered[0]}–P.${pagesCovered[pagesCovered.length - 1]}`)
      : '专题精讲';

    // Compute active spoken lecture duration (exclude hours of trailing silence after video ended)
    const nonSilentChunks = (session.chunks || []).filter((c) => c && c.text && !c.silent);
    const activeDurationSec = nonSilentChunks.length
      ? Math.max(...nonSilentChunks.map((c) => Number(c.elapsedSec) || 0))
      : (Number(session.durationSec) || 0);

    const compactFeed = entries.map((e) => {
      const sp = sanePage(e.page);
      const parts = [`[${formatRelTime(e.elapsedSec)}] ${sp ? 'P.' + sp + ' ' : ''}${fixAccountingHomophones(e.section || '')}`];
      if (e.textbookRef) parts.push(`  书本对应: ${fixAccountingHomophones(e.textbookRef)}`);
      if (e.teacherExtras && e.teacherExtras.length) parts.push(`  老师补充: ${e.teacherExtras.map(fixAccountingHomophones).join('；')}`);
      if (e.examAlerts && e.examAlerts.length) parts.push(`  ★考点/作业: ${e.examAlerts.map(fixAccountingHomophones).join('；')}`);
      return parts.join('\n');
    }).join('\n');

    const confusedFeed = confusedList.map((c) => `[${formatRelTime(c.elapsedSec)}] ${fixAccountingHomophones(c.question || '没听懂标记')} → ${fixAccountingHomophones(c.explanation)}`).join('\n');
    const boardFeed = boards.map((b) => `[${formatRelTime(b.elapsedSec)}] ${fixAccountingHomophones(b.summary)}`).join('\n');

    // Merge unique specialist vocabulary across chunks (exclude basic/general Japanese words for JLPT N1 user)
    const BASIC_JP_RE = /^(振り返る|確認|目標|目標設定|試験|税理士試験|合格|合格率|復習|予習|勉強|学習|授業|時間配分|問題|解答|回答|解説|理解|暗記|習慣|生活|体調|管理|環境|計画|準備|確認シート|面談|作文|メモ|チェック|スピード|正確性|テキスト|問題集|講義|予定|締切|宿題|注意|重要|大事)$/;
    const vocabMap = new Map();
    for (const e of entries) {
      for (const v of (e.vocab || [])) {
        const jp = fixAccountingHomophones(String((v && v.jp) || '').trim());
        if (jp && !BASIC_JP_RE.test(jp) && !vocabMap.has(jp)) {
          vocabMap.set(jp, { ...v, jp, zh: fixAccountingHomophones(v.zh || '') });
        }
      }
    }
    const vocabRows = [...vocabMap.values()];

    // Pre-PDF Live Web-Search Accounting Term Verification Gate
    const cacheFile = path.join(process.env.HOME || '', 'fishpet-hub-data', 'lecture-copilot', 'term-verify-cache.json');
    const webVerify = await verifyLectureTermsBeforePdf({
      entries,
      vocabRows,
      rawText: compactFeed,
      cacheFile,
    }).catch(() => ({ verified: [], glossaryBlock: '' }));

    const synthPrompt = [
      `请将以下一节全日语课程的实时记录，整理成一份高质量的【课后复习精讲文档】（Markdown 格式，中文为主，保留关键日语专业术语）。`,
      `说明：学生已通过 JLPT N1，完全不需要基础日语词汇讲解或假名注音，请聚焦学科专业逻辑、会计/税法实务与考试策略。`,
      `课程：${session.title || (book && book.title) || '日语课堂'} | 日期：${session.startedAt.slice(0, 10)}${hasRealPages ? ` | 覆盖页码：${pageRange}` : ' | 类型：导学/专题精讲（无特定课本页码，严禁编造或出现任何 P.XXX 页码）'}`,
      '',
      webVerify.glossaryBlock ? `${webVerify.glossaryBlock}\n` : '',
      '【课中实时整理记录】',
      compactFeed.slice(0, 12000) || '（无有效片段）',
      '',
      boardFeed ? `【板书/PPT 拍照解析】\n${boardFeed.slice(0, 2500)}\n` : '',
      confusedFeed ? `【课中标记的“没听懂”难点】\n${confusedFeed.slice(0, 2500)}\n` : '',
      '请严格按以下结构输出 Markdown（不要在开头重复写一级标题 #）：',
      '## 1. 本节核心脉络（3~5条总览）',
      hasRealPages
        ? '## 2. 按课本页码精讲（只写老师补充的干货、例子、推导和板书，每小节注明真实页码 P.XX）'
        : '## 2. 核心要点精讲（按主题分段整理老师强调的干货、策略、例子与避坑提醒，不要虚构页码）',
      '## 3. ⭐ 考点预警与作业/要求清单（若无则写“本节未提及明确考试/作业安排”）',
      '## 4. ❓ 课中难点与易错复盘',
      '## 5. 📝 课后 5 题快速自测（每题附简明参考答案，帮学生 3 分钟检验是否掌握）',
    ].join('\n');

    const llmRes = await aiService.complete({
      systemPrompt: '你是顶级双语学习笔记整理专家。去重合并、结构清晰、突出考试重点与书外干货，杜绝流水账，绝不虚构课本页码。',
      prompt: synthPrompt,
      maxTokens: 2800,
      temperature: 0.3,
      timeoutMs: 65000,
    });

    const bodyMd = fixAccountingHomophones(llmRes.ok ? llmRes.text : `## 课中实时记录汇总\n\n${compactFeed || '暂无内容'}`);

    const vocabMd = vocabRows.length
      ? '\n\n## 6. 📘 本节核心专业术语表\n\n| 专业术语 | 读音 | 专业释义 |\n|---|---|---|\n'
        + vocabRows.map((v) => `| ${v.jp} | ${v.reading || '-'} | ${v.zh || '-'} |`).join('\n')
      : '';

    const exLinkMap = new Map();
    for (const e of entries) {
      for (const lx of (e.linkedExercises || [])) {
        if (!lx || !lx.rawPage) continue;
        const key = `${lx.subBook}:${lx.printedPage}`;
        if (!exLinkMap.has(key)) {
          exLinkMap.set(key, {
            section: e.section || e.chapter || '',
            subBook: lx.subBook || '問題集',
            printedPage: lx.printedPage,
            heading: lx.heading || '',
          });
        }
      }
    }
    const exLinkRows = [...exLinkMap.values()];
    const exLinksMd = exLinkRows.length
      ? '\n\n## 7. 📝 本节关联习题索引（教材 ↔ 問題集）\n\n| 对应知识点 | 习题册 / 真题册 | 页码 | 题目提示 |\n|---|---|---|---|\n'
        + exLinkRows.map((x) => `| ${x.section || '-'} | ${x.subBook} | P.${x.printedPage} | ${x.heading || '-'} |`).join('\n')
      : '';

    const transcriptMd = (session.chunks || []).length
      ? '\n\n---\n\n## 附录：带时间轴日语原声转写\n\n'
        + session.chunks
          .filter((c) => c.text)
          .map((c) => {
            const sp = sanePage(c.page);
            return `- **${formatRelTime(c.elapsedSec)}**${sp ? ` (P.${sp})` : ''}：${fixAccountingHomophones(c.text)}`;
          })
          .join('\n')
      : '';

    const displayTitle = session.title || (book && book.title) || '日语课堂笔记';
    const titleSuffix = hasRealPages ? `（${pageRange}）` : '';
    const headerMd = [
      `# ${displayTitle}${titleSuffix}`,
      '',
      `> 📅 日期：${session.startedAt.slice(0, 10)} ｜ ⏱ 有效讲授：${formatRelTime(activeDurationSec)} ｜ 📚 课本：${(book && book.title) || '未绑定'} ｜ 🎙 干货要点：${entries.length} 段`,
      '',
    ].join('\n');

    const fullMarkdown = headerMd + bodyMd + vocabMd + exLinksMd + transcriptMd + '\n';
    const mainBodyHtml = renderMarkdownBodyHtml(bodyMd + vocabMd + exLinksMd);
    const snapshotsHtml = Array.isArray(pageSnapshots) && pageSnapshots.length
      ? `<section class="textbook-snaps">
          <h2>📖 教材原页截图对照（共 ${pageSnapshots.length} 页）</h2>
          ${pageSnapshots.map((sp) => `
            <figure class="tb-snap-card">
              <figcaption>📖 课本 P.${escapeHtml(sp.page)}${sp.section ? ` · ${escapeHtml(sp.section)}` : ''}</figcaption>
              <img src="${sp.dataUri}" alt="教材原页 P.${escapeHtml(sp.page)}" />
            </figure>
          `).join('')}
        </section>`
      : '';
    const appendixHtml = transcriptMd ? `<section class="appendix">${renderMarkdownBodyHtml(transcriptMd)}</section>` : '';

    // Print-grade A4 HTML version (ready for headless Chrome --print-to-pdf)
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(displayTitle)}${escapeHtml(titleSuffix)}</title>
<style>
  @page { size: A4; margin: 15mm 14mm 16mm 14mm; }
  * { box-sizing: border-box; }
  body {
    font-family: "PingFang SC", "Hiragino Sans", "Microsoft YaHei", "Yu Gothic UI", -apple-system, sans-serif;
    color: #0f172a;
    background: #ffffff;
    max-width: 820px;
    margin: 0 auto;
    padding: 18px 22px 40px;
    font-size: 13.5px;
    line-height: 1.72;
  }
  .doc-banner {
    background: linear-gradient(135deg, #1d4ed8 0%, #2563eb 60%, #3b82f6 100%);
    color: #ffffff;
    border-radius: 12px;
    padding: 18px 22px;
    margin-bottom: 18px;
  }
  .doc-banner h1 {
    margin: 0 0 8px 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: 0.2px;
    color: #ffffff;
    border: none;
    padding: 0;
  }
  .doc-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 16px;
    font-size: 12px;
    color: rgba(255, 255, 255, 0.92);
  }
  .doc-meta span {
    background: rgba(255, 255, 255, 0.16);
    padding: 2px 9px;
    border-radius: 999px;
  }
  h2 {
    font-size: 15.5px;
    font-weight: 700;
    color: #1e3a8a;
    margin: 20px 0 10px;
    padding: 6px 10px;
    background: #eff6ff;
    border-left: 4px solid #2563eb;
    border-radius: 0 6px 6px 0;
    break-after: avoid;
    page-break-after: avoid;
  }
  h3 {
    font-size: 14px;
    font-weight: 700;
    color: #0f172a;
    margin: 14px 0 6px;
    padding-bottom: 3px;
    border-bottom: 1px dashed #cbd5e1;
    break-after: avoid;
    page-break-after: avoid;
  }
  p { margin: 6px 0 8px; }
  ul, ol { margin: 6px 0 10px; padding-left: 20px; }
  li { margin: 4px 0; }
  li strong { color: #1e293b; }
  blockquote {
    margin: 10px 0;
    padding: 9px 13px;
    background: #fefce8;
    border-left: 4px solid #eab308;
    border-radius: 0 8px 8px 0;
    color: #713f12;
    font-size: 12.8px;
  }
  code {
    background: #f1f5f9;
    color: #0f172a;
    padding: 1px 5px;
    border-radius: 4px;
    font-size: 12.2px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0 14px;
    font-size: 12.5px;
    break-inside: auto;
  }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th {
    background: #1e40af;
    color: #ffffff;
    text-align: left;
    padding: 7px 10px;
    font-weight: 600;
  }
  td {
    padding: 6.5px 10px;
    border-bottom: 1px solid #e2e8f0;
    vertical-align: top;
  }
  tbody tr:nth-child(even) { background: #f8fafc; }
  hr { border: none; border-top: 1px solid #cbd5e1; margin: 18px 0; }
  .appendix {
    margin-top: 22px;
    padding-top: 8px;
    border-top: 2px solid #e2e8f0;
    font-size: 11.5px;
    color: #475569;
    line-height: 1.55;
  }
  .appendix h2 {
    font-size: 13.5px;
    background: #f1f5f9;
    border-left-color: #64748b;
    color: #334155;
  }
  .appendix ul { padding-left: 16px; }
  .appendix li { margin: 2.5px 0; }
  .textbook-snaps { margin-top: 22px; }
  .tb-snap-card {
    margin: 12px 0 18px;
    padding: 10px 12px;
    border: 1px solid #cbd5e1;
    border-radius: 10px;
    background: #f8fafc;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .tb-snap-card figcaption {
    font-size: 12.5px;
    font-weight: 700;
    color: #1e3a8a;
    margin-bottom: 8px;
  }
  .tb-snap-card img {
    display: block;
    width: 100%;
    height: auto;
    max-height: 225mm;
    object-fit: contain;
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    background: #ffffff;
  }
  @media print {
    body { max-width: none; padding: 0; }
    .doc-banner { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    h2, th, blockquote, tbody tr:nth-child(even) { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
<div class="doc-banner">
  <h1>${escapeHtml(displayTitle)}${escapeHtml(titleSuffix)}</h1>
  <div class="doc-meta">
    <span>📅 日期：${escapeHtml(session.startedAt.slice(0, 10))}</span>
    <span>⏱ 有效讲授：${escapeHtml(formatRelTime(activeDurationSec))}</span>
    <span>📚 教材：${escapeHtml((book && book.title) || '未绑定')}</span>
    <span>🎙 干货要点：${entries.length} 段</span>
    ${hasRealPages ? `<span>📖 范围：${escapeHtml(pageRange)}</span>` : ''}
  </div>
</div>
${mainBodyHtml}
${snapshotsHtml}
${appendixHtml}
</body>
</html>`;

    // Short Telegram-friendly summary
    const examList = entries.flatMap((e) => e.examAlerts || []);
    const telegramSummary = [
      `🎓 课堂精讲笔记已生成！`,
      `📚 ${displayTitle}${titleSuffix}`,
      `⏱ 有效讲授 ${formatRelTime(activeDurationSec)} ｜ 有效要点 ${entries.length} 段 ｜ 难点标记 ${confusedList.length} 处`,
      examList.length ? `\n⭐ 捕捉到的考点/作业：\n• ${examList.slice(0, 5).join('\n• ')}` : '',
      `\n完整 PDF / Markdown 笔记已生成归档。`,
    ].filter(Boolean).join('\n');

    return {
      ok: true,
      pageRange,
      hasRealPages,
      pagesCovered,
      activeDurationSec,
      markdown: fullMarkdown,
      html,
      telegramSummary,
    };
  }

  return {
    analyzeChunk,
    explainConfused,
    analyzeBlackboard,
    synthesizeFinalNotes,
  };
}

module.exports = {
  createNoteSynthesizer,
  formatRelTime,
};
