'use strict';

/**
 * Textbook-Grounded Lecture Note Synthesizer
 * - Live chunk analysis: aligns Japanese transcript to matched textbook pages, extracts ONLY teacher extras, exam alerts & key Japanese terms
 * - "Confused" instant rescue: explains the last ~90s of Japanese lecture in plain Chinese anchored to textbook content
 * - Blackboard photo OCR & integration via GLM-4V
 * - End-of-class full Markdown + print-ready HTML study guide synthesizer
 */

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
    .map((p) => `--- 课本第 ${p.page} 页（${p.heading || 'P.' + p.page}）---\n${String(p.text || '').slice(0, 1400)}`)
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
    const cleanTx = String(transcript || '').trim();
    if (!cleanTx) {
      return { ok: true, skipped: true, reason: 'empty-transcript' };
    }

    const recentText = recentTranscripts.slice(-2).map((t) => t.text).filter(Boolean).join('\n');
    const textbookCtx = formatTextbookSnippet(matchedPages);
    const fallbackPage = matchedPages.length ? matchedPages[0].page : 0;

    const systemPrompt = [
      '你是一名精通日本大学/专门学校课堂教学的双语学术助教（日语授课 → 中文精炼笔记）。',
      '核心原则：',
      '1. 学生手头已经有课本，绝不要大段复述课本原文！书上已有的内容只用一句话标明「见 P.XX」带过。',
      '2. 重点提炼「老师口头补充的例子、通俗理解、推导逻辑、易错提醒」以及「考试重点/作业/截止时间」（例如听到 テストに出る、大事、重要、線引いて、レポート、来週まで 等）。',
      '3. 如果这一段纯属课堂杂音、点名、寒暄闲聊或无实质知识，将 status 设为 "chitchat"。',
      '4. 严格只输出合法 JSON，不要附带任何 Markdown 说明文字。',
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
      '  "vocab": [{"jp": "専門用語", "reading": "せんもんようご", "zh": "中文释义"}]',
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
      section: String(j.section || '').trim(),
      textbookRef: String(j.textbookRef || '').trim(),
      teacherExtras: Array.isArray(j.teacherExtras) ? j.teacherExtras.map((x) => String(x || '').trim()).filter(Boolean) : [],
      examAlerts: Array.isArray(j.examAlerts) ? j.examAlerts.map((x) => String(x || '').trim()).filter(Boolean) : [],
      vocab: Array.isArray(j.vocab)
        ? j.vocab
            .filter((v) => v && v.jp)
            .slice(0, 6)
            .map((v) => ({
              jp: String(v.jp || '').trim(),
              reading: String(v.reading || '').trim(),
              zh: String(v.zh || '').trim(),
            }))
        : [],
    };
  }

  async function explainConfused({ bookTitle = '', matchedPages = [], recentTranscripts = [], question = '' }) {
    const joined = recentTranscripts.map((t) => `[${formatRelTime(t.elapsedSec)}] ${t.text}`).join('\n');
    const textbookCtx = formatTextbookSnippet(matchedPages);

    const prompt = [
      `学生在全日语课堂（${bookTitle || '课堂'}）上刚刚按了「没听懂」急救按钮！`,
      question ? `学生追问：${question}` : '',
      '',
      '【对应课本页】',
      textbookCtx,
      '',
      '【最近 1~2 分钟老师原话】',
      joined || '（暂无语音转写）',
      '',
      '请用**极其通俗、一眼看懂的中文**直接帮学生救场（控制在 250 字以内）：',
      '1. 一句话点破：老师刚才到底在讲什么核心意思？',
      '2. 结合课本对应页（标出 P.XX），用大白话讲透逻辑/举个生活化类比；',
      '3. 把原话里最关键的 2~3 个日语专业词/口语表达标上假名和中文。',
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

  async function synthesizeFinalNotes({ session, book }) {
    const entries = (session.entries || []).filter((e) => e.status !== 'chitchat');
    const confusedList = session.confused || [];
    const boards = session.boards || [];
    const pagesCovered = [...new Set(entries.map((e) => e.page).filter(Boolean))].sort((a, b) => a - b);
    const pageRange = pagesCovered.length
      ? (pagesCovered.length === 1 ? `P.${pagesCovered[0]}` : `P.${pagesCovered[0]}–P.${pagesCovered[pagesCovered.length - 1]}`)
      : '未标页';

    const compactFeed = entries.map((e) => {
      const parts = [`[${formatRelTime(e.elapsedSec)}] ${e.page ? 'P.' + e.page + ' ' : ''}${e.section || ''}`];
      if (e.textbookRef) parts.push(`  书本对应: ${e.textbookRef}`);
      if (e.teacherExtras && e.teacherExtras.length) parts.push(`  老师补充: ${e.teacherExtras.join('；')}`);
      if (e.examAlerts && e.examAlerts.length) parts.push(`  ★考点/作业: ${e.examAlerts.join('；')}`);
      return parts.join('\n');
    }).join('\n');

    const confusedFeed = confusedList.map((c) => `[${formatRelTime(c.elapsedSec)}] ${c.question || '没听懂标记'} → ${c.explanation}`).join('\n');
    const boardFeed = boards.map((b) => `[${formatRelTime(b.elapsedSec)}] ${b.summary}`).join('\n');

    // Merge unique vocabulary across chunks
    const vocabMap = new Map();
    for (const e of entries) {
      for (const v of (e.vocab || [])) {
        if (v && v.jp && !vocabMap.has(v.jp)) vocabMap.set(v.jp, v);
      }
    }
    const vocabRows = [...vocabMap.values()];

    const synthPrompt = [
      `请将以下一节全日语课程的实时记录，整理成一份高质量的【课后复习精讲文档】（Markdown 格式，中文为主，保留关键日语术语+假名）。`,
      `课程：${session.title || (book && book.title) || '日语课堂'} | 日期：${session.startedAt.slice(0, 10)} | 覆盖页码：${pageRange}`,
      '',
      '【课中实时整理记录】',
      compactFeed.slice(0, 12000) || '（无有效片段）',
      '',
      boardFeed ? `【板书/PPT 拍照解析】\n${boardFeed.slice(0, 2500)}\n` : '',
      confusedFeed ? `【课中标记的“没听懂”难点】\n${confusedFeed.slice(0, 2500)}\n` : '',
      '请严格按以下结构输出 Markdown：',
      '## 1. 本节核心脉络（3~5条总览）',
      '## 2. 按课本页码精讲（只写老师补充的干货、例子、推导和板书，每小节注明 P.XX）',
      '## 3. ⭐ 考点预警与作业/截止清单（若无则写“本节未提及明确考试/作业安排”）',
      '## 4. ❓ 课中难点复盘（针对标记过没听懂的地方重点巩固）',
      '## 5. 📝 课后 5 题快速自测（附折叠/底部简明答案，帮学生 3 分钟检验是否掌握）',
    ].join('\n');

    const llmRes = await aiService.complete({
      systemPrompt: '你是顶级双语学习笔记整理专家。去重合并、结构清晰、突出考试重点与书外干货，杜绝流水账。',
      prompt: synthPrompt,
      maxTokens: 2800,
      temperature: 0.3,
      timeoutMs: 65000,
    });

    const bodyMd = llmRes.ok ? llmRes.text : `## 课中实时记录汇总\n\n${compactFeed || '暂无内容'}`;

    const vocabMd = vocabRows.length
      ? '\n\n## 6. 🈶 本节日语核心术语表\n\n| 日语原词 | 读音（假名） | 中文释义 |\n|---|---|---|\n'
        + vocabRows.map((v) => `| ${v.jp} | ${v.reading || '-'} | ${v.zh || '-'} |`).join('\n')
      : '';

    const transcriptMd = (session.chunks || []).length
      ? '\n\n---\n\n## 附录：带时间轴日语原声转写\n\n'
        + session.chunks
          .filter((c) => c.text)
          .map((c) => `- **${formatRelTime(c.elapsedSec)}**${c.page ? ` (P.${c.page})` : ''}：${c.text}`)
          .join('\n')
      : '';

    const headerMd = [
      `# ${session.title || (book && book.title) || '日语课堂笔记'}（${pageRange}）`,
      '',
      `> 📅 日期：${session.startedAt.slice(0, 10)} ｜ ⏱ 时长：${formatRelTime(session.durationSec || 0)} ｜ 📚 课本：${(book && book.title) || '未绑定'} ｜ 🎙 有效片段：${entries.length} 段`,
      '',
    ].join('\n');

    const fullMarkdown = headerMd + bodyMd + vocabMd + transcriptMd + '\n';

    // Lightweight self-contained printable HTML version
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(session.title || '课堂笔记')} (${escapeHtml(pageRange)})</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "PingFang SC", sans-serif; max-width: 820px; margin: 28px auto; padding: 0 20px 60px; color: #1e293b; line-height: 1.7; }
  pre { white-space: pre-wrap; font-family: inherit; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; }
  h1 { font-size: 1.5rem; margin-bottom: 8px; }
  .meta { color: #64748b; font-size: 0.9rem; margin-bottom: 18px; }
  @media print { body { margin: 0; max-width: none; } pre { border: none; background: #fff; padding: 0; } }
</style>
</head>
<body>
<h1>${escapeHtml(session.title || (book && book.title) || '日语课堂笔记')}（${escapeHtml(pageRange)}）</h1>
<div class="meta">日期：${escapeHtml(session.startedAt.slice(0, 10))} ｜ 覆盖页码：${escapeHtml(pageRange)} ｜ 有效片段：${entries.length} 段</div>
<pre>${escapeHtml(fullMarkdown)}</pre>
</body>
</html>`;

    // Short Telegram-friendly summary
    const examList = entries.flatMap((e) => e.examAlerts || []);
    const telegramSummary = [
      `🎓 课堂精讲笔记已生成！`,
      `📚 ${session.title || (book && book.title) || '日语课堂'}（${pageRange}）`,
      `⏱ 时长 ${formatRelTime(session.durationSec || 0)} ｜ 有效要点 ${entries.length} 段 ｜ 难点标记 ${confusedList.length} 处`,
      examList.length ? `\n⭐ 捕捉到的考点/作业：\n• ${examList.slice(0, 5).join('\n• ')}` : '',
      `\n完整 Markdown 笔记已附上（并已同步本地/Google Drive 归档）。`,
    ].filter(Boolean).join('\n');

    return {
      ok: true,
      pageRange,
      pagesCovered,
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
