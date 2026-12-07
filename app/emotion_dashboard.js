/* ===========================================================================
 * 大肥鱼桌宠 —— 非官方个人实验分支
 * ---------------------------------------------------------------------------
 * 源码来源：https://github.com/ygc06/fishpet-release
 * 本分支修改者：JTomBall
 *
 * 声明：未获原作者明确授权，仅供小范围测试交流，请勿商用或二次分发。
 *       原作者如有异议，请通过仓库 issue 联系，将立即停止分发并配合处理。
 *
 * 素材：Live2D「大肥鱼」角色模型、贴图、原角色形象版权归角色原作者
 *       （神宫凉子 / 霓虹猫_NeonNeko 等），详见《素材来源与授权说明.md》。
 *       第三方组件（Electron / Live2D Cubism / PixiJS / ws 等）各自受其许可证约束。
 * =========================================================================== */
(function () {
    var React = window.React;
    if (!React || !window.ReactDOM) {
      console.error("[fishpet-emotion] React runtime missing");
      return;
    }
    var h = React.createElement;

    var ENDPOINT = "/api/fishpet-emotion.dashboard";
    var POLL_MS = 5000;
    var listeners = new Set();
    var openState = false;

    function emit() {
      for (var listener of Array.from(listeners)) {
        try { listener(); } catch (_) {}
      }
    }

    function subscribe(listener) {
      listeners.add(listener);
      return function () { listeners.delete(listener); };
    }

    function getOpen() {
      return openState;
    }

    function setOpen(next) {
      var value = Boolean(next);
      if (openState === value) return;
      openState = value;
      emit();
    }

    function useOpen() {
      return React.useSyncExternalStore(subscribe, getOpen, getOpen);
    }

    function cx() {
      return Array.prototype.slice.call(arguments).filter(Boolean).join(" ");
    }

    function arr(value) {
      return Array.isArray(value) ? value : [];
    }

    function obj(value) {
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    }

    function str(value) {
      return value == null ? "" : String(value);
    }

    function num(value, fallback) {
      var parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : (fallback == null ? 0 : fallback);
    }

    function cny(value, symbol) {
      var parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 0) return "未采集";
      var digits = parsed > 0 && parsed < 0.01 ? 6 : 4;
      var fixed = parsed.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
      return (symbol || "¥") + fixed;
    }

    function roleCostText(role, label) {
      var value = obj(role);
      if ((value.status !== "estimated" && value.status !== "partial") || value.cost == null) {
        return label + " 未采集";
      }
      return label + " " + cny(value.cost, value.symbol);
    }

    function roleTokens(role) {
      var value = obj(role);
      var usage = obj(value.usage);
      var total = Number(usage.totalTokens);
      if (!Number.isFinite(total)) {
        total = num(usage.inputTokens) + num(usage.cacheReadTokens)
          + num(usage.cacheWriteTokens) + num(usage.outputTokens);
      }
      return Number.isFinite(total) && total > 0 ? total + " tok" : "";
    }

    function time(ms) {
      var value = Number(ms);
      if (!Number.isFinite(value) || value <= 0) return "";
      return new Date(value).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    }

    function dateTime(ms) {
      var value = Number(ms);
      if (!Number.isFinite(value) || value <= 0) return "";
      return new Date(value).toLocaleString("zh-CN", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    }

    function secondsToMs(value) {
      var parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed <= 0) return 0;
      return parsed < 100000000000 ? parsed * 1000 : parsed;
    }

    function secondsTime(value) {
      return time(secondsToMs(value));
    }

    function secondsDateTime(value) {
      return dateTime(secondsToMs(value));
    }

    function age(ms, now) {
      var value = Number(ms);
      if (!Number.isFinite(value) || value <= 0) return "";
      var delta = Math.max(0, Number(now || Date.now()) - value);
      var minutes = Math.floor(delta / 60000);
      if (minutes < 1) return "刚刚";
      if (minutes < 60) return minutes + " 分钟前";
      var hours = Math.floor(minutes / 60);
      if (hours < 24) return hours + " 小时前";
      return Math.floor(hours / 24) + " 天前";
    }

    function duration(fromMs, now) {
      var value = Number(fromMs);
      if (!Number.isFinite(value) || value <= 0) return "";
      var minutes = Math.max(1, Math.round((Number(now || Date.now()) - value) / 60000));
      if (minutes < 60) return minutes + " 分钟";
      var hours = Math.floor(minutes / 60);
      var rest = minutes % 60;
      return hours + " 小时" + (rest ? " " + rest + " 分" : "");
    }

    function budgetWarningText(value) {
      var warning = obj(value);
      var reason = str(warning.reason);
      var label = reason === "calls"
        ? "判读调用"
        : reason === "tokens"
          ? "今日 token"
          : reason === "cost"
            ? "今日费用"
            : "用量";
      return label + " " + str(warning.used || 0) + " / " + str(warning.limit || 0);
    }

    function budgetWarningSummary(value) {
      return arr(obj(value).warnings).map(budgetWarningText).join(" · ");
    }

    function budgetHasWarning(value, reason) {
      return arr(obj(value).warnings).some(function (warning) {
        return str(obj(warning).reason) === reason;
      });
    }

    function percent(value, range) {
      var lo = Number(range && range[0]);
      var hi = Number(range && range[1]);
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi === lo) return 0;
      return Math.max(0, Math.min(100, ((Number(value) - lo) / (hi - lo)) * 100));
    }

    function roundWeight(round) {
      var delta = obj(round && round.delta);
      var keys = ["valence", "energy", "arousal", "dominance", "clinginess", "trust"];
      var heavy = 0;
      for (var key of keys) {
        if (delta[key] != null) heavy = Math.max(heavy, Math.abs(num(delta[key])));
      }
      if (!heavy) return { label: "几乎没动", tone: "muted" };
      if (heavy <= 3) return { label: "擦一下", tone: "ok" };
      if (heavy <= 7) return { label: "有点在意", tone: "ok" };
      if (heavy <= 12) return { label: "明显", tone: "warn" };
      if (heavy <= 18) return { label: "挺重", tone: "warn" };
      if (heavy <= 25) return { label: "很重", tone: "bad" };
      return { label: "极重", tone: "bad" };
    }

    async function loadDashboard(signal) {
      if (signal && signal.aborted) {
        var aborted = new Error("AbortError");
        aborted.name = "AbortError";
        throw aborted;
      }
      if (!window.pet || typeof window.pet.emotionDashboard !== "function") {
        throw new Error("emotion-bridge-unavailable");
      }
      var body = await window.pet.emotionDashboard();
      if (!body || body.ok !== true || !body.value) {
        throw new Error((body && body.error) || "emotion-dashboard-unavailable");
      }
      return body.value;
    }

    function StatusDot(props) {
      return h("span", {
        className: cx("dfe-status-dot", props.tone ? "is-" + props.tone : ""),
        "aria-hidden": "true",
      });
    }

    function Empty(props) {
      return h("div", { className: "dfe-empty" }, props.children || "还没有记录");
    }

    function Section(props) {
      return h(
        "section",
        { className: cx("dfe-card", props.className) },
        props.title
          ? h(
            "div",
            { className: "dfe-card-head" },
            h("h3", null, props.title),
            props.meta ? h("span", null, props.meta) : null,
            props.action || null,
          )
          : null,
        props.children,
      );
    }

    function Chip(props) {
      return h("span", { className: cx("dfe-chip", props.className) }, props.children);
    }

    function KeyValue(props) {
      return h(
        "div",
        { className: "dfe-kv" },
        h("span", null, props.label),
        h("strong", { className: props.className }, props.value),
      );
    }

    function Quote(props) {
      return h(
        "div",
        { className: cx("dfe-quote", props.className) },
        props.label ? h("div", { className: "dfe-quote-label" }, props.label) : null,
        h("p", null, str(props.children) || "（没有留下内容）"),
      );
    }

    function MetaLine(props) {
      var bits = arr(props.items).filter(Boolean);
      if (!bits.length) return null;
      return h("div", { className: "dfe-meta-line" }, bits.map(function (item, index) {
        return h("span", { key: index }, item);
      }));
    }

    function TabButton(props) {
      return h(
        "button",
        {
          type: "button",
          className: cx("dfe-tab", props.active && "is-active"),
          onClick: props.onClick,
          role: "tab",
          "aria-selected": Boolean(props.active),
        },
        props.label,
        props.count ? h("span", { className: "dfe-tab-count" }, props.count) : null,
      );
    }

    function HeaderButton() {
      var open = useOpen();
      return h(
        "button",
        {
          type: "button",
          className: cx("dfe-header-button", open && "is-active"),
          title: open ? "收起小肥鱼情绪看板" : "打开小肥鱼情绪看板",
          "aria-label": open ? "收起情绪看板" : "打开情绪看板",
          "aria-pressed": open,
          onClick: function () { setOpen(!open); },
        },
        h("span", { className: "dfe-header-fish", "aria-hidden": "true" }, "🐟"),
        h("span", { className: "dfe-header-label" }, "情绪"),
      );
    }

    function AxisBar(props) {
      var definition = obj(props.definition);
      var value = num(props.value);
      var position = percent(value, definition.range);
      var fillStyle;
      if (definition.center == null) {
        fillStyle = { left: "0%", width: position + "%" };
      } else {
        var center = percent(definition.center, definition.range);
        fillStyle = value >= definition.center
          ? { left: center + "%", width: Math.max(0, position - center) + "%" }
          : { left: position + "%", width: Math.max(0, center - position) + "%" };
      }
      return h(
        "div",
        { className: "dfe-axis-track" },
        definition.center != null
          ? h("i", { className: "dfe-axis-center", style: { left: percent(definition.center, definition.range) + "%" } })
          : null,
        h("i", { className: cx("dfe-axis-fill", "axis-" + definition.key), style: fillStyle }),
        h("b", { className: "dfe-axis-dot", style: { left: position + "%" } }),
      );
    }

    function AxisCard(props) {
      var axis = obj(props.axis);
      var note = str(axis.note || axis.description);
      return h(
        "div",
        {
          className: "dfe-axis-card",
          title: note,
          "aria-label": str(axis.name) + "：" + str(axis.label) + "，" +
            str(axis.displayValue) + (note ? "。 " + note : ""),
        },
        h("div", { className: "dfe-axis-top" },
          h("span", null, str(axis.name)),
          h("strong", null, str(axis.displayValue)),
        ),
        h("div", { className: "dfe-axis-label" }, str(axis.label)),
        h(AxisBar, { definition: axis, value: axis.value }),
      );
    }

    function FlowStep(props) {
      return h(
        "div",
        { className: cx("dfe-flow-step", props.tone && "is-" + props.tone) },
        h("div", { className: "dfe-flow-index" }, props.index),
        h(
          "div",
          { className: "dfe-flow-body" },
          h("h4", null, props.title),
          props.children,
        ),
      );
    }

    function RoundSummary(props) {
      var round = obj(props.round);
      var status = str(round.status);
      var tone = status === "ok" ? "ok" : status === "blocked" ? "warn" : status === "failed" ? "bad" : "muted";
      var weight = roundWeight(round);
      var label = status === "ok" ? "已判读"
        : status === "blocked" ? "体力不足"
          : status === "failed" ? "判读失败"
            : status === "crisis" ? "安全线"
              : "旧快照";
      return h(
        "div",
        { className: "dfe-round-summary" },
        h(StatusDot, { tone: tone }),
        h("span", null, label),
        status === "ok" || status === "blocked" ? h(Chip, { className: weight.tone === "warn" ? "is-warn" : weight.tone === "bad" ? "is-down" : "is-good" }, "落得 " + weight.label) : null,
        round.attempts != null ? h("span", null, "调用 " + round.attempts + " 次") : null,
        round.at ? h("span", { className: "dfe-spacer" }) : null,
        round.at ? h("time", null, dateTime(round.at)) : null,
      );
    }

    function RoundCosts(props) {
      var round = obj(props.round);
      var costs = obj(round.modelCosts);
      var judge = obj(costs.judge);
      var reply = obj(costs.reply);
      var total = cny(costs.totalCny, costs.symbol);
      return h("div", { className: "dfe-cost-panel" },
        h("div", { className: "dfe-cost-line" },
          h("b", null, "小模型判读"),
          h("span", null,
            (judge.status === "estimated" || judge.status === "partial") && judge.cost != null
              ? cny(judge.cost, judge.symbol)
              : "未采集"),
          roleTokens(judge) ? h("small", null, roleTokens(judge)) : null,
          judge.reason ? h("em", { title: judge.reason }, judge.reason) : null,
        ),
        h("div", { className: "dfe-cost-line" },
          h("b", null, "大模型回复"),
          h("span", null,
            (reply.status === "estimated" || reply.status === "partial") && reply.cost != null
              ? cny(reply.cost, reply.symbol)
              : "未采集"),
          roleTokens(reply) ? h("small", null, roleTokens(reply)) : null,
          reply.reason ? h("em", { title: reply.reason }, reply.reason) : null,
        ),
        h("div", { className: "dfe-cost-total" },
          h("span", null, "本轮合计"),
          h("b", null, total),
          h("small", null, "按 DSH 当前价目估算"),
        ),
      );
    }

    function CalculationBlock(props) {
      var round = obj(props.round);
      var calc = obj(round.calculation);
      var proposed = obj(calc.proposedDelta);
      var before = obj(calc.before);
      var after = obj(calc.after);
      var burst = obj(calc.burst);
      var regulation = obj(calc.regulation);
      var names = { valence: "心情", energy: "精力", arousal: "唤醒", dominance: "底气", clingy: "黏人", clinginess: "黏人", trust: "信任" };
      var keys = ["valence", "energy", "arousal", "dominance", "clingy", "trust"];
      var rows = keys.filter(function (key) {
        return proposed[key] != null || before[key] != null || after[key] != null;
      });
      if (!rows.length && !burst.key && !regulation.strategy) return null;
      return h("details", { className: "dfe-inner-details" },
        h("summary", null, "怎么算的", h("span", null, "模型原值 / 落地值")),
        rows.length
          ? h("table", { className: "dfe-axis-table" },
            h("thead", null, h("tr", null,
              h("th", null, "数值"), h("th", null, "模型想加"), h("th", null, "原来"), h("th", null, "落地"),
            )),
            h("tbody", null, rows.map(function (key) {
              var p = proposed[key];
              var b = before[key];
              var a = after[key];
              return h("tr", { key: key },
                h("td", null, names[key]),
                h("td", { className: num(p) > 0 ? "is-up" : num(p) < 0 ? "is-down" : "" }, p == null ? "—" : (num(p) > 0 ? "+" : "") + num(p).toFixed(1)),
                h("td", null, b == null ? "—" : num(b).toFixed(1)),
                h("td", null, a == null ? "—" : num(a).toFixed(1)),
              );
            })),
          )
          : null,
        burst.key
          ? h("p", { className: "dfe-small" }, "爆发加值：" + (burst.key || "") + " " + (num(burst.delta) > 0 ? "+" : "") + num(burst.delta).toFixed(1) + (burst.why ? " · " + burst.why : ""))
          : null,
        regulation.strategy
          ? h("p", { className: "dfe-small" }, "情绪调节：" + regulation.strategy + (regulation.summary ? " · " + regulation.summary : ""))
          : null,
      );
    }

    function RoundFlow(props) {
      var round = obj(props.round);
      var data = obj(props.data);
      var feeling = obj(round.feeling);
      var action = obj(round.action);
      var event = obj(round.event);
      var episode = obj(round.episode);
      var judgement = obj(round.judgement);
      var judgementLast = obj(round.judgementLast);
      var read = obj(round.read);
      var monologue = obj(round.monologue);
      var beats = arr(round.beats);
      var words = arr(feeling.words);
      var mask = obj(round.mask);
      var surge = obj(round.surge);
      var sting = obj(round.sting);
      var status = str(round.status);
      var gate;
      if (status === "failed") {
        gate = h("p", { className: "dfe-muted" }, "判读失败：" + (round.errorCode || "未知原因"));
      } else if (status === "crisis") {
        gate = h("p", { className: "dfe-muted" }, "安全线接管。");
      } else if (status === "legacy") {
        gate = h("p", { className: "dfe-muted" }, "旧状态快照。");
      } else if (status === "blocked") {
        gate = h("p", { className: "dfe-muted" }, "体力不足，这一轮没有进入判读。");
      } else {
        gate = h("p", null, "已进入判读。");
      }

      var heartBits = [];
      if (monologue.text) {
        heartBits.push(h(Quote, {
          key: "monologue",
          label: "内心独白",
          className: "is-inner",
        }, str(monologue.text)));
      } else {
        heartBits.push(h("p", { key: "monologue-empty", className: "dfe-muted" }, "这一轮没有留下独立独白。"));
      }
      if (words.length) {
        heartBits.push(h("div", { className: "dfe-chip-row", key: "words" }, words.map(function (word, index) {
          return h(Chip, { key: index, className: "is-feeling" }, word);
        })));
      }
      if (feeling.carry) heartBits.push(h("p", { key: "carry", className: "dfe-small" }, "这股劲：" + (feeling.carry === "沿用" ? "还在沿着上一轮走" : feeling.carry === "变了" ? "被这一轮改掉了" : "已经空了")));
      if (feeling.letGo) heartBits.push(h("p", { key: "letgo", className: "dfe-small" }, "放下：" + feeling.letGo));
      if (!heartBits.length) heartBits.push(h("p", { key: "empty", className: "dfe-muted" }, "没留下情绪词。"));

      var actionText;
      if (action.final) {
        actionText = h("div", null,
          h("div", { className: "dfe-action-final" }, h("b", null, action.final)),
          action.reason ? h("p", { className: "dfe-small" }, action.reason) : null,
          action.changed
            ? h("p", { className: "dfe-small is-warn" }, "模型：" + (action.proposed || "空") + " → 最终：" + action.final)
            : null,
        );
      } else {
        actionText = h("p", { className: "dfe-muted" }, "没有动作。");
      }

      var ledgerText;
      if (event.type) {
        var episodeLine;
        if (episode.logged) {
          episodeLine = "记下「" + (episode.type || event.type) + "」" +
            (episode.reopened ? "，这次是复燃" : "") +
            (episode.mentions > 1 ? "，前后提过 " + episode.mentions + " 次" : "");
        } else if (episode.why) {
          episodeLine = "没记（" + episode.why + "）";
        } else {
          episodeLine = "未落账";
        }
        ledgerText = h("div", null,
          h("div", { className: "dfe-event-line" },
            h(Chip, { className: "is-event" }, event.type),
            event.label ? h(Chip, null, event.label) : null,
            event.who ? h(Chip, { className: "is-muted" }, "记成：" + event.who) : null,
            event.weight != null ? h(Chip, { className: "is-muted" }, "重量 " + num(event.weight).toFixed(0) + "/10") : null,
            event.unsolved ? h(Chip, { className: "is-warn" }, "还没过去") : null,
          ),
          event.what ? h("p", { className: "dfe-small" }, "记下：" + event.what) : null,
          event.quote ? h(Quote, { label: "原话", className: "is-neutral" }, event.quote) : h("p", { className: "dfe-muted" }, "无原话。"),
          h("p", { className: "dfe-small" }, episodeLine),
        );
      } else {
        ledgerText = h("p", { className: "dfe-muted" }, "未落账。");
      }

      var slow;
      if (judgement.text) {
        slow = h("div", null,
          h(Quote, { className: "is-warm" }, judgement.text),
          judgement.at ? h("p", { className: "dfe-small" }, "上次改：" + secondsDateTime(judgement.at)) : null,
          judgementLast.reason ? h("p", { className: "dfe-small" }, (judgementLast.update ? "更新：" : "没改：") + judgementLast.reason) : null,
        );
      } else {
        slow = h("p", { className: "dfe-muted" }, "还没形成。");
      }

      var signalBits = [];
      if (mask.kind) signalBits.push("嘴上：" + mask.kind + (mask.q ? "「" + mask.q + "」" : ""));
      if (surge.kind) signalBits.push("冲动：" + surge.kind + " Lv." + num(surge.level));
      if (sting.kind) signalBits.push("刺痛：" + sting.kind + " Lv." + num(sting.level));

      return h("div", { className: "dfe-flow" },
        h(FlowStep, { index: "01", title: "判读状态", tone: status === "failed" ? "bad" : null }, gate),
        h(FlowStep, { index: "02", title: "她这一轮听见" },
          h(Quote, { label: "原话", className: "is-neutral" }, str(round.user) || "这一轮没有文字原话。"),
          read.text
            ? h(Quote, { label: "她怎么理解", className: "is-warm" }, str(read.text))
            : h("p", { className: "dfe-muted" }, "这一轮没有留下独立理解。"),
          beats.length
            ? h("div", { className: "dfe-beats" }, beats.map(function (beat, index) {
              return h(Chip, { key: index, className: num(beat.v) > 0 ? "is-up" : "is-down" },
                (num(beat.v) > 0 ? "+" : "") + num(beat.v) + " · " + str(beat.q));
            }))
            : null,
          signalBits.length
            ? h("div", { className: "dfe-chip-row" }, signalBits.map(function (line, index) {
              return h(Chip, { key: index, className: "is-warn" }, line);
            }))
            : null,
          !beats.length && !signalBits.length
            ? h("p", { className: "dfe-muted" }, "这句没有额外的语气或刺痛信号；其余判断交给大模型。")
            : null,
        ),
        h(FlowStep, { index: "03", title: "她心里" }, heartBits),
        h(FlowStep, { index: "04", title: "动作", tone: action.changed ? "warn" : null }, actionText),
        h(FlowStep, { index: "05", title: "事件账" }, ledgerText),
        h(FlowStep, { index: "06", title: "慢判断" }, slow),
        round.usage
          ? h(FlowStep, { index: "07", title: "用量" },
            h("div", { className: "dfe-usage-line" },
              round.usage.calls != null ? "调用 " + round.usage.calls + " 次" : null,
              round.usage.inputTokens != null ? "输入 " + round.usage.inputTokens + " tok" : null,
              round.usage.outputTokens != null ? "输出 " + round.usage.outputTokens + " tok" : null,
            ),
            !round.usage.calls && round.usage.inputTokens == null
              ? h("p", { className: "dfe-muted" }, "调用方没有上报判读 token。")
              : null,
          )
          : null,
      );
    }

    function RoundCard(props) {
      var round = obj(props.round);
      var index = num(props.index);
      var userText = str(round.user);
      var reply = obj(round.reply);
      var costs = obj(round.modelCosts);
      var status = str(round.status);
      var badge = status === "ok" ? "判读" : status === "blocked" ? "挡住" : status === "failed" ? "失败" : status === "crisis" ? "安全线" : "旧快照";
      return h(
        "article",
        { className: "dfe-round" },
        userText ? h("div", { className: "dfe-message is-user" }, h("div", { className: "dfe-bubble" }, userText)) : null,
        reply.text ? h("div", { className: "dfe-message is-her" }, h("div", { className: "dfe-bubble" }, reply.text)) : null,
        h(
          "details",
          { open: index === 0 ? true : undefined },
          h(
            "summary",
            { className: "dfe-round-head" },
            h("span", { className: cx("dfe-badge", "is-" + (status === "ok" ? "ok" : status === "failed" ? "bad" : status === "blocked" ? "warn" : "muted")) }, badge),
            h("span", { className: "dfe-round-user" }, userText ? userText.slice(0, 34) + (userText.length > 34 ? "…" : "") : "（没有原话）"),
            h("span", { className: "dfe-round-cost-mini" },
              roleCostText(costs.judge, "判") + " · " + roleCostText(costs.reply, "回")),
            h("span", { className: "dfe-spacer" }),
            h("time", null, time(round.at) || "—"),
            h("span", { className: "dfe-chevron" }, "›"),
          ),
          h("div", { className: "dfe-round-detail" },
            !reply.text
              ? h("div", { className: "dfe-reply-missing" }, "回复未采集。")
              : h("div", { className: "dfe-reply-source" }, "采集 " + (dateTime(reply.at) || "未记录") + " · " + (reply.source || "integration")),
            h(RoundSummary, { round: round }),
            h(RoundCosts, { round: round }),
            h(RoundFlow, { round: round, data: props.data }),
            h(CalculationBlock, { round: round }),
            (function () {
              var before = obj(round.axesBefore);
              var after = obj(round.axesAfter);
              var keys = ["valence", "energy", "arousal", "dominance", "clinginess", "trust"];
              if (!Object.keys(before).length && !Object.keys(after).length) return null;
              var names = { valence: "心情", energy: "精力", arousal: "唤醒", dominance: "底气", clinginess: "黏人", trust: "信任" };
              return h("details", { className: "dfe-inner-details" },
                h("summary", null, "账本数字 · 内部核对"),
                h("table", { className: "dfe-axis-table" },
                  h("thead", null, h("tr", null,
                    h("th", null, "轴"), h("th", null, "之前"), h("th", null, "之后"), h("th", null, "变化"),
                  )),
                  h("tbody", null, keys.map(function (key) {
                    var b = before[key];
                    var a = after[key];
                    var delta = b != null && a != null ? num(a) - num(b) : num(obj(round.delta)[key]);
                    return h("tr", { key: key },
                      h("td", null, names[key]),
                      h("td", null, b == null ? "—" : num(b).toFixed(1)),
                      h("td", null, a == null ? "—" : num(a).toFixed(1)),
                      h("td", { className: delta > 0 ? "is-up" : delta < 0 ? "is-down" : "" },
                        Math.abs(delta) < 0.05 ? "·" : (delta > 0 ? "+" : "") + delta.toFixed(1)),
                    );
                  })),
                ),
              );
            })(),
          ),
        ),
      );
    }

    function HistoryChart(props) {
      var data = obj(props.data);
      var generatedAt = num(data.generatedAt, Date.now());
      var points = arr(obj(data.history).points);
      var axes = arr(data.axes);
      var initialKey = axes.length ? str(axes[0].key) : "valence";
      var [axisKey, setAxisKey] = React.useState(initialKey);
      var [hours, setHours] = React.useState(24);
      var definition = axes.find(function (axis) { return axis.key === axisKey; }) || obj(axes[0]);
      if (!definition.key) definition = { key: "valence", name: "心情", range: [-100, 100] };

      var current = arr(axes).find(function (axis) { return axis.key === definition.key; });
      var since = generatedAt - hours * 3600000;
      var chartPoints = points
        .filter(function (point) { return num(point.at) >= since && obj(point.axes)[definition.key] != null; })
        .map(function (point) { return { at: num(point.at), value: num(obj(point.axes)[definition.key]) }; });
      if (current && (!chartPoints.length || chartPoints[chartPoints.length - 1].at < generatedAt)) {
        chartPoints.push({ at: generatedAt, value: num(current.value) });
      }
      var width = 420;
      var height = 165;
      var padX = 22;
      var padY = 18;
      var lo = num(obj(definition.range)[0], -100);
      var hi = num(obj(definition.range)[1], 100);
      var start = chartPoints.length ? chartPoints[0].at : since;
      var end = chartPoints.length ? chartPoints[chartPoints.length - 1].at : generatedAt;
      var span = Math.max(1, end - start);
      var path = chartPoints.map(function (point, index) {
        var x = padX + ((point.at - start) / span) * (width - padX * 2);
        var y = height - padY - percent(point.value, [lo, hi]) / 100 * (height - padY * 2);
        return (index ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2);
      }).join(" ");
      var values = chartPoints.map(function (point) { return point.value; });
      var min = values.length ? Math.min.apply(Math, values) : num(current && current.value);
      var max = values.length ? Math.max.apply(Math, values) : num(current && current.value);

      return h("div", {
        className: "dfe-chart-wrap",
        title: "只显示本版本实际记录过的判读点。",
      },
        h("div", { className: "dfe-chart-controls" },
          h("div", { className: "dfe-segment" },
            [[3, "3 小时"], [24, "24 小时"], [168, "7 天"]].map(function (pair) {
              return h("button", {
                key: pair[0],
                type: "button",
                className: hours === pair[0] ? "is-active" : "",
                onClick: function () { setHours(pair[0]); },
              }, pair[1]);
            }),
          ),
          h("span", { className: "dfe-chart-count" }, chartPoints.length + " 个采样"),
        ),
        h("div", { className: "dfe-axis-picker" }, axes.map(function (axis) {
          return h("button", {
            key: axis.key,
            type: "button",
            className: axisKey === axis.key ? "is-active" : "",
            onClick: function () { setAxisKey(axis.key); },
          }, axis.name);
        })),
        h("div", { className: "dfe-chart-card" },
          h("div", { className: "dfe-chart-title" },
            h("b", null, definition.name),
            h("span", null, "现在 " + (current ? current.displayValue + " · " + current.label : "—")),
          ),
          h("svg", {
            viewBox: "0 0 " + width + " " + height,
            className: "dfe-chart",
            role: "img",
            "aria-label": definition.name + "历史曲线",
          },
          h("line", { x1: padX, y1: height / 2, x2: width - padX, y2: height / 2, className: "dfe-chart-grid" }),
          h("line", { x1: padX, y1: padY, x2: padX, y2: height - padY, className: "dfe-chart-grid" }),
          path ? h("path", { d: path, className: "dfe-chart-path axis-" + definition.key }) : null,
          chartPoints.length
            ? h("circle", {
              cx: width - padX,
              cy: height - padY - percent(chartPoints[chartPoints.length - 1].value, [lo, hi]) / 100 * (height - padY * 2),
              r: 3.5,
              className: "dfe-chart-dot",
            })
            : null,
          ),
          h("div", { className: "dfe-chart-foot" },
            h("span", null, chartPoints.length ? dateTime(chartPoints[0].at) : "这段时间没有记录"),
            h("span", null, values.length ? "低 " + min.toFixed(1) + " · 高 " + max.toFixed(1) : "曲线从新版启用后开始"),
            h("span", null, chartPoints.length ? dateTime(chartPoints[chartPoints.length - 1].at) : "—"),
          ),
        ),
      );
    }

    function EpisodeList(props) {
      var items = arr(props.items);
      if (!items.length) return h(Empty, null, "没有未完的事。");
      return h("div", { className: "dfe-list" }, items.map(function (item, index) {
        return h("div", { className: "dfe-list-item", key: index },
          h("div", { className: "dfe-list-top" },
            h(Chip, { className: "is-event" }, item.type || "记着"),
            item.label ? h(Chip, null, item.label) : null,
            item.emo ? h(Chip, { className: "is-feeling" }, item.emo) : null,
            item.who ? h(Chip, { className: "is-muted" }, item.who) : null,
            h("span", { className: "dfe-spacer" }),
            h("span", { className: "dfe-muted" }, "提过 " + item.mentions + " 次"),
          ),
          item.quote
            ? h("p", { className: "dfe-list-quote" }, "「" + item.quote + "」")
            : h("p", { className: "dfe-muted" }, "无原话。"),
          h(MetaLine, {
            items: [
              item.openedAt ? "首次 " + secondsDateTime(item.openedAt) : "",
              item.lastMentionAt ? "最近 " + secondsDateTime(item.lastMentionAt) : "",
              item.recalls ? "后来想过 " + item.recalls + " 次" : "",
              item.asks ? "问过 " + item.asks + " 次" : "",
            ],
          }),
        );
      }));
    }

    function InnerSection(props) {
      var inner = obj(props.inner);
      var gaps = arr(inner.gaps);
      var scars = arr(inner.scars);
      var core = arr(inner.coreMemory);
      var good = arr(obj(props.episodes).good);
      var groups = [
        ["还没说完的话", gaps, function (item) {
          return h("div", { className: "dfe-list-item" },
            h("p", null, item.text || "（内容已空）"),
            h(MetaLine, { items: [item.createdAt ? "记于 " + secondsDateTime(item.createdAt) : "", item.sharedAt ? "主动提过 " + secondsDateTime(item.sharedAt) : "还没主动提"] }),
          );
        }],
        ["她说别再提的疤", scars, function (item) {
          return h("div", { className: "dfe-list-item" },
            h(Chip, { className: "is-warn" }, item.topic || item.core || "敏感话题"),
            h(MetaLine, { items: [item.createdAt ? secondsDateTime(item.createdAt) : "", item.hits ? "撞到过 " + item.hits + " 次" : ""] }),
          );
        }],
        ["识海 · 长期记住", core, function (item) {
          return h("div", { className: "dfe-list-item" },
            h("p", null, item.text || "（内容已空）"),
            h(MetaLine, { items: [item.createdDate || (item.createdAt ? secondsDateTime(item.createdAt) : ""), item.by ? "来自 " + item.by : ""] }),
          );
        }],
        ["她还记着的认真", good, function (item) {
          return h("div", { className: "dfe-list-item" },
            h(Chip, { className: "is-good" }, item.label || item.type || "亲近"),
            h("p", { className: "dfe-list-quote" }, item.quote ? "「" + item.quote + "」" : "（没有原话，只记着那次）"),
            h(MetaLine, { items: [item.lastMentionAt ? secondsDateTime(item.lastMentionAt) : ""] }),
          );
        }],
      ];
      var any = groups.some(function (group) { return group[1].length; });
      if (!any) return h(Empty, null, "现在没有牵挂。");
      return h("div", { className: "dfe-groups" }, groups.map(function (group) {
        return h("details", { className: "dfe-inner-details", key: group[0], open: group[1].length && group[0] === "还没说完的话" ? true : undefined },
          h("summary", null, group[0], h("span", null, group[1].length ? String(group[1].length) : "0")),
          group[1].length
            ? h("div", { className: "dfe-list" }, group[1].map(function (item, index) { return h(React.Fragment, { key: index }, group[2](item)); }))
            : h(Empty, null, "这里现在是空的。"),
        );
      }));
    }

    function BackgroundCard(props) {
      var bg = obj(props.background);
      var activity = obj(bg.localActivity);
      return h(Section, { title: "独处时", meta: bg.lastPassAt ? "上次经过 " + secondsDateTime(bg.lastPassAt) : "" },
        activity.text
          ? h("div", { className: "dfe-background-main" },
            h("p", { className: "dfe-background-activity" }, activity.text),
            h(MetaLine, {
              items: [
                activity.kind ? "类型：" + activity.kind : "",
                activity.level ? "强度 " + activity.level : "",
                activity.startedAt ? "开始于 " + secondsDateTime(activity.startedAt) : "",
                activity.seenAt ? "上次看到 " + secondsDateTime(activity.seenAt) : "",
              ],
            }),
          )
          : h("p", { className: "dfe-muted" }, "现在没有记录到本地活动。"),
      );
    }

    function NowPanel(props) {
      var data = obj(props.data);
      var activity = obj(data.activity);
      var now = obj(data.now);
      var round = obj(data.currentRound);
      var episodes = obj(data.episodes);
      var feelings = arr(now.feelings);
      var extremes = arr(obj(now.extreme).items);
      var spirit = obj(now.spirit);
      var totalTurns = num(obj(data.her).totalTurns);
      return h(React.Fragment, null,
        h(Section, { className: "dfe-now-card", title: "此刻", meta: data.generatedAt ? time(data.generatedAt) : "" },
          h("div", { className: "dfe-activity-line" },
            h(StatusDot, { tone: activity.kind === "away" ? "muted" : activity.kind === "sleeping" ? "warn" : "ok" }),
            h("b", null, totalTurns ? (activity.label || "状态未知") : "等你开口"),
            activity.ageSeconds ? h("span", null, age(data.generatedAt - activity.ageSeconds * 1000, data.generatedAt)) : null,
          ),
          h("div", { className: "dfe-chip-row" },
            feelings.length
              ? feelings.map(function (word, index) { return h(Chip, { key: index, className: "is-feeling" }, word); })
              : h(Chip, { className: "is-muted" }, "暂无情绪词"),
            extremes.map(function (item, index) {
              return h(Chip, { key: "ex-" + index, className: "is-extreme" },
                (item.label || item.key) + (item.locked ? " · 锁着" : " · 刚进") +
                (item.at ? " · " + duration(secondsToMs(item.at), data.generatedAt) : ""),
              );
            }),
          ),
          h("div", { className: "dfe-spirit", title: str(spirit.note) },
            h("div", { className: "dfe-spirit-top" },
              h("span", null, "精力"),
              h("b", null, num(spirit.value).toFixed(0) + "/100"),
              h("em", null, spirit.label || "")),
            h("div", { className: "dfe-soft-track" }, h("i", { style: { width: percent(spirit.value, [0, 100]) + "%" } })),
          ),
        ),
        h(Section, { title: "六轴" },
          h("div", { className: "dfe-axis-grid" }, arr(data.axes).map(function (axis) {
            return h(AxisCard, { key: axis.key, axis: axis });
          })),
        ),
        h(Section, { title: "这一轮", meta: round.at ? time(round.at) : "" },
          h(RoundSummary, { round: round }),
          h(RoundFlow, { round: round, data: data }),
        ),
        h(Section, { title: "未完的事", meta: episodes.openCount ? episodes.openCount + " 件" : "" },
          h(EpisodeList, { items: episodes.open }),
        ),
        h(Section, { title: "心里记着" },
          h(InnerSection, { inner: data.inner, episodes: episodes }),
        ),
        h(BackgroundCard, { background: data.background }),
      );
    }

    function HistoryPanel(props) {
      var data = obj(props.data);
      var status = obj(obj(data.history).status);
      return h(React.Fragment, null,
        h(Section, { title: "最近变化", meta: status.records ? status.records + " 轮" : "" },
          h(HistoryChart, { data: data }),
        ),
        h(Section, { title: "未完的事", meta: obj(data.episodes).openCount ? obj(data.episodes).openCount + " 件" : "" },
          h(EpisodeList, { items: obj(data.episodes).open }),
        ),
        h(Section, { title: "心里记着" },
          h(InnerSection, { inner: data.inner, episodes: data.episodes }),
        ),
        h(Section, { title: "记录", meta: status.available ? "正常" : "降级" },
          h("div", { className: "dfe-kv-grid", title: "只用于看板，不参与情绪判读。" },
            h(KeyValue, { label: "可回放轮数", value: String(status.records || 0) }),
            h(KeyValue, { label: "最早记录", value: status.earliestAt ? dateTime(status.earliestAt) : "还没有" }),
            h(KeyValue, { label: "最近记录", value: status.latestAt ? dateTime(status.latestAt) : "还没有" }),
            h(KeyValue, { label: "保留", value: num(status.retentionDays, 7) + " 天" }),
          ),
          status.lastError ? h("p", { className: "dfe-small is-warn" }, "观测层问题：" + status.lastError) : null,
        ),
      );
    }

    function RoundsPanel(props) {
      var data = obj(props.data);
      var rounds = arr(data.rounds);
      var status = obj(obj(data.history).status);
      return h(Section, { title: "逐轮", meta: rounds.length ? rounds.length + " 轮" : "" },
        !status.available
          ? h("div", { className: "dfe-warning" }, "逐轮记录不可用：" + (status.lastError || "未知原因"))
          : null,
        rounds.length
          ? h("div", { className: "dfe-round-list" }, rounds.map(function (round, index) {
            return h(RoundCard, { key: round.id || round.at || index, round: round, index: index, data: data });
          }))
          : h(Empty, null, "等下一轮。"),
      );
    }

    function RuntimePanel(props) {
      var data = obj(props.data);
      var runtime = obj(data.runtime);
      var llm = obj(runtime.llm);
      var usage = obj(runtime.usage);
      var stats = obj(runtime.stats);
      var budget = obj(runtime.budget);
      var limits = obj(budget.limits);
      var budgetWarnings = arr(budget.warnings);
      var budgetWarningLine = budgetWarningSummary(budget);
      var observed = obj(runtime.observedUsage);
      var today = obj(observed.today);
      var background = obj(runtime.background);
      var budgetTone = budget.unavailable
        ? "bad"
        : budget.circuitOpen
          ? "warn"
          : budgetWarnings.length
            ? "warn"
            : Object.keys(budget).length
              ? "ok"
              : "muted";
      var budgetState = budget.unavailable
        ? "不可用"
        : budget.circuitOpen
          ? "已熔断"
          : budgetWarnings.length
            ? "用量提醒"
            : Object.keys(budget).length
              ? "正常"
              : "未提供";
      return h(React.Fragment, null,
        h(Section, { title: "运行", meta: runtime.lastUpdatedAt ? time(runtime.lastUpdatedAt) : "" },
          h("div", { className: "dfe-health-grid" },
            h("div", { className: "dfe-health" },
              h(StatusDot, { tone: runtime.ready ? "ok" : "bad" }),
              h("span", null, "插件"),
              h("b", null, runtime.ready ? (runtime.readonly ? "只读" : "正常") : "未就绪"),
            ),
            h("div", { className: "dfe-health" },
              h(StatusDot, { tone: llm.available ? "ok" : "warn" }),
              h("span", null, "判读模型"),
              h("b", null, llm.available ? "有路由" : "暂不可用"),
            ),
            h("div", { className: "dfe-health" },
              h(StatusDot, { tone: background.started ? (background.busy ? "warn" : "ok") : "muted" }),
              h("span", null, "后台生活"),
              h("b", null, background.started ? (background.busy ? "正在跑" : "已启动") : "未启动"),
            ),
            h("div", { className: "dfe-health" },
              h(StatusDot, { tone: budgetTone }),
              h("span", null, "用量提醒"),
              h("b", null, budgetState),
            ),
          ),
          h("div", { className: "dfe-kv-grid" },
            h(KeyValue, { label: "Provider", value: llm.provider || "未选" }),
            h(KeyValue, { label: "Model", value: llm.model || "未选" }),
            h(KeyValue, { label: "路由来源", value: llm.route || llm.reason || "—" }),
            h(KeyValue, { label: "数据目录", value: runtime.dataDirName || "—" }),
            h(KeyValue, { label: "Schema", value: String(runtime.schemaVersion || "—") }),
            h(KeyValue, { label: "后台间隔", value: background.intervalMs ? Math.round(background.intervalMs / 60000) + " 分钟" : "—" }),
          ),
          !llm.available ? h("p", { className: "dfe-small is-warn" }, "判读路由不可用。") : null,
        ),
        h(Section, {
          title: "用量提醒",
          meta: budget.day ? "账期 " + budget.day : "每日提醒线",
        },
          !Object.keys(budget).length
            ? h("p", { className: "dfe-muted" }, "当前插件没有提供预算状态，请在 profile 中检查 judge 配置。")
            : h(React.Fragment, null,
              budget.unavailable
                ? h("p", { className: "dfe-small is-warn" }, "预算账本不可用，判读已按失败关闭处理；不会继续产生模型调用。")
                : null,
              budget.circuitOpen
                ? h("p", { className: "dfe-small is-warn" },
                  "连续失败已触发熔断" +
                  (budget.circuitOpenUntil ? "，预计 " + dateTime(budget.circuitOpenUntil) + " 后恢复。" : "。"),
                )
                : null,
              budgetWarnings.length
                ? h("div", { className: "dfe-warning" },
                  h("b", null, "已达到今日提醒线"),
                  h("p", null, budgetWarningLine + "。判读仍会继续，不会因这些数值停止。"),
                )
                : null,
              h("div", { className: "dfe-kv-grid" },
                h(KeyValue, {
                  label: "今日判读",
                  value: str(budget.calls || 0) + (limits.dailyCallLimit ? " / " + limits.dailyCallLimit : " / 不限"),
                  className: budgetHasWarning(budget, "calls") ? "is-warn" : "",
                }),
                h(KeyValue, {
                  label: "今日 token",
                  value: str(budget.totalTokens || 0) + (limits.dailyTokenLimit ? " / " + limits.dailyTokenLimit : " / 不限"),
                  className: budgetHasWarning(budget, "tokens") ? "is-warn" : "",
                }),
                h(KeyValue, {
                  label: "输入 / 输出",
                  value: str(budget.inputTokens || 0) + " / " + str(budget.outputTokens || 0),
                }),
                h(KeyValue, {
                  label: "连续失败",
                  value: str(budget.consecutiveFailures || 0) + (limits.consecutiveFailureLimit ? " / " + limits.consecutiveFailureLimit : " / 不限"),
                }),
                h(KeyValue, {
                  label: "熔断冷却",
                  value: limits.circuitCooldownMs ? Math.round(num(limits.circuitCooldownMs) / 60000) + " 分钟" : "—",
                }),
                h(KeyValue, {
                  label: "上游费用",
                  value: budget.cost
                    ? str(budget.currency || "费用") + " " + str(budget.cost)
                    : limits.dailyCostLimit
                      ? "0 / " + limits.dailyCostLimit
                      : "未上报",
                }),
              ),
              h("p", { className: "dfe-small" },
                "调用数、token 和费用达到提醒线后只提示，不阻断判读；预算文件损坏与连续模型失败仍会停止或冷却。",
              ),
            ),
        ),
        h(Section, { title: "判读与调用" },
          h("div", { className: "dfe-kv-grid" },
            h(KeyValue, { label: "累计成功", value: String(usage.judged || 0) }),
            h(KeyValue, { label: "累计失败", value: String(usage.failed || 0) }),
            h(KeyValue, { label: "降级轮次", value: String(usage.degraded || 0) }),
            h(KeyValue, { label: "本进程成功", value: String(stats.judged || 0) }),
            h(KeyValue, { label: "本进程失败", value: String(stats.failed || 0) }),
            h(KeyValue, { label: "重复事件", value: String(stats.duplicate || 0) }),
            h(KeyValue, { label: "重试", value: String(stats.retried || 0) }),
            h(KeyValue, { label: "最后判读", value: usage.lastJudgeAt ? dateTime(usage.lastJudgeAt) : "还没有" }),
          ),
        ),
        h(Section, { title: "今日用量", meta: today.reportedRounds ? today.reportedRounds + " 轮" : "未采集" },
          today.reportedRounds
            ? h("div", { className: "dfe-kv-grid" },
              h(KeyValue, { label: "判读轮数", value: String(today.reportedRounds) }),
              h(KeyValue, { label: "模型调用", value: String(today.calls || 0) }),
              h(KeyValue, { label: "输入", value: String(today.billedInputTokens || today.inputTokens || 0) + " tok" }),
              h(KeyValue, { label: "输出", value: String(today.outputTokens || 0) + " tok" }),
              h(KeyValue, { label: "总 token", value: String(today.totalTokens || 0) }),
              h(KeyValue, { label: "缓存命中", value: today.cacheHitRate == null ? "无缓存读数" : today.cacheHitRate + "%" }),
              h(KeyValue, { label: "判读侧上报费用", value: today.cost ? ((today.currency || "费用") + " " + today.cost) : "未采集" }),
              h(KeyValue, { label: "平均 token", value: today.reportedRounds ? Math.round(num(today.totalTokens) / today.reportedRounds) + " / 轮" : "—" }),
            )
            : h("p", { className: "dfe-muted" }, "今日暂无判读用量读数；逐轮费用区会分别标出未采集。"),
          h("details", { className: "dfe-inner-details" },
            h("summary", null, "口径说明"),
            h("p", { className: "dfe-small" }, "这一节只汇总小模型判读的 DSH usage；两段模型费用在每轮顶部单独显示。"),
            h("p", { className: "dfe-small" }, "累计 " + (observed.reportedRounds || 0) + " 轮 · " + (observed.totalTokens || 0) + " token · 缓存 " + (observed.cacheHitRate == null ? "—" : observed.cacheHitRate + "%") + "。"),
            h("p", { className: "dfe-small" }, "逐轮费用按 DSH 当前价目与真实 usage 估算；不会沿用旧手机看板的固定费率。"),
          ),
        ),
        h(Section, { title: "来源与边界", meta: "只读" },
          h("details", { className: "dfe-inner-details" },
            h("summary", null, "说明"),
            h("p", { className: "dfe-small" }, "只读本机情绪插件的 state / layer2 / 观测历史。"),
            h("p", { className: "dfe-small" }, "不连接 AstrBot、Python、QQ、语音或向量服务，也没有写入入口。"),
            arr(runtime.limitations).length
              ? h("ul", { className: "dfe-limit-list" }, arr(runtime.limitations).map(function (line, index) {
                return h("li", { key: index }, line);
              }))
              : null,
          ),
        ),
      );
    }

    function Drawer(props) {
      var open = useOpen();
      var [expanded, setExpanded] = React.useState(false);
      var [tab, setTab] = React.useState("now");
      var [data, setData] = React.useState(null);
      var [state, setState] = React.useState({ loading: false, error: "", lastOkAt: 0 });
      var [reloadKey, setReloadKey] = React.useState(0);

      React.useEffect(function () {
        if (!open) return undefined;
        var alive = true;
        var controller = null;
        var timer = null;
        function schedule() {
          if (!alive) return;
          timer = setTimeout(refresh, POLL_MS);
        }
        async function refresh() {
          if (!alive) return;
          if (controller) controller.abort();
          controller = new AbortController();
          setState(function (prev) { return { loading: !prev.lastOkAt, error: "", lastOkAt: prev.lastOkAt }; });
          try {
            var value = await loadDashboard(controller.signal);
            if (!alive) return;
            setData(value);
            setState({ loading: false, error: "", lastOkAt: Date.now() });
            schedule();
          } catch (error) {
            if (!alive || error.name === "AbortError") return;
            setState(function (prev) {
              return { loading: false, error: error.message || "connection_failed", lastOkAt: prev.lastOkAt };
            });
            schedule();
          }
        }
        refresh();
        return function () {
          alive = false;
          if (timer) clearTimeout(timer);
          if (controller) controller.abort();
        };
      }, [open, reloadKey]);

      React.useEffect(function () {
        if (!open) return undefined;
        function onKey(event) {
          if (event.key === "Escape") setOpen(false);
        }
        window.addEventListener("keydown", onKey);
        return function () { window.removeEventListener("keydown", onKey); };
      }, [open]);

      if (!open) return null;
      var current = obj(data);
      var runtime = obj(current.runtime);
      var llm = obj(runtime.llm);
      var budgetWarningLine = budgetWarningSummary(runtime.budget);
      var historyStatus = obj(obj(current.history).status);
      var offline = Boolean(state.error);
      var tabs = [
        { id: "now", label: "此刻" },
        { id: "history", label: "轨迹" },
        { id: "rounds", label: "逐轮", count: arr(current.rounds).length || null },
        { id: "runtime", label: "运行" },
      ];

      return h(
        "div",
        { className: cx("dfe-overlay", expanded && "is-expanded"), "data-dfe-open": "true" },
        h("button", {
          type: "button",
          className: "dfe-backdrop",
          "aria-label": "关闭情绪看板",
          onClick: function () { setOpen(false); },
        }),
        h(
          "aside",
          { className: "dfe-drawer", role: "dialog", "aria-modal": "true", "aria-label": "小肥鱼情绪看板" },
          h(
            "header",
            { className: "dfe-drawer-head", title: "按住顶部拖动情绪看板" },
            h("div", { className: "dfe-brand" },
              h("div", { className: "dfe-brand-fish" }, "🐟"),
              h("div", null,
                h("h2", null, "情绪看板"),
                h("div", { className: "dfe-brand-sub" },
                  h(StatusDot, { tone: offline ? "warn" : llm.available ? "ok" : "muted" }),
                  offline
                    ? "最后更新 " + (time(state.lastOkAt) || "—")
                    : llm.available
                      ? "已聊 " + num(obj(current.her).totalTurns) + " 轮"
                      : "判读暂不可用",
                ),
              ),
            ),
            h("div", { className: "dfe-head-tools" },
              h("button", {
                type: "button",
                className: "dfe-icon-button",
                title: "重新连接",
                "aria-label": "重新连接",
                onClick: function () { setReloadKey(function (value) { return value + 1; }); },
              }, "↻"),
              h("button", {
                type: "button",
                className: "dfe-icon-button",
                title: expanded ? "收小看板" : "展开看板",
                "aria-label": expanded ? "收小看板" : "展开看板",
                onClick: function () { setExpanded(!expanded); },
              }, expanded ? "⇥" : "⤢"),
              h("button", {
                type: "button",
                className: "dfe-icon-button is-close",
                title: "关闭",
                "aria-label": "关闭情绪看板",
                onClick: function () { setOpen(false); },
              }, "×"),
            ),
          ),
          offline
            ? h("div", { className: "dfe-offline" },
              h("span", null, state.lastOkAt ? "显示最后数据 · " + time(state.lastOkAt) : "连不上看板"),
              h("button", { type: "button", onClick: function () { setReloadKey(function (value) { return value + 1; }); } }, "重试"),
            )
            : null,
          !offline && budgetWarningLine
            ? h("div", { className: "dfe-budget-notice", role: "status", title: budgetWarningLine },
              h("b", null, "用量提醒"),
              h("span", null, budgetWarningLine),
              h("em", null, "判读继续"),
            )
            : null,
          h("nav", { className: "dfe-tabs", role: "tablist" },
            tabs.map(function (item) {
              return h(TabButton, {
                key: item.id,
                label: item.label,
                count: item.count,
                active: tab === item.id,
                onClick: function () { setTab(item.id); },
              });
            }),
          ),
          h(
            "div",
            { className: "dfe-content" },
            state.loading && !data
              ? h("div", { className: "dfe-loading" }, h("span", null, "🐟"), h("p", null, "读取中…"))
              : !data
                ? h("div", { className: "dfe-loading is-error" },
                  h("span", null, "⚠"),
                  h("p", null, state.error || "看板不可用"),
                  h("button", { type: "button", onClick: function () { setReloadKey(function (value) { return value + 1; }); } }, "再试一次"),
                )
                : tab === "now"
                  ? h(NowPanel, { data: data })
                  : tab === "history"
                    ? h(HistoryPanel, { data: data })
                    : tab === "rounds"
                      ? h(RoundsPanel, { data: data })
                      : h(RuntimePanel, { data: data }),
          ),
          h("footer", { className: "dfe-drawer-foot" },
            h("span", null, "只读 · 自动刷新"),
            h("span", null, current.generatedAt ? time(current.generatedAt) + " 更新" : "等待更新"),
          ),
        ),
      );
    }

    var CSS = [
      ".dfe-header-button{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 8px;border:1px solid transparent;border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap;opacity:.82;transition:background .15s ease,border-color .15s ease,opacity .15s ease}",
      ".dfe-header-button:hover,.dfe-header-button.is-active{opacity:1;background:color-mix(in srgb,currentColor 7%,transparent);border-color:color-mix(in srgb,currentColor 11%,transparent)}",
      ".dfe-header-fish{font-size:15px;line-height:1}",
      ".dfe-header-label{font-weight:600}",
      ".dfe-overlay{--dfe-bg:#f6f8fb;--dfe-card:#fff;--dfe-card2:#f8fafc;--dfe-ink:#18212d;--dfe-ink2:#5d6979;--dfe-ink3:#8d98a7;--dfe-line:#e5eaf1;--dfe-accent:#2e947d;--dfe-accent-soft:#e5f4ef;--dfe-blue:#477bdb;--dfe-amber:#bb8121;--dfe-red:#c7585e;--dfe-shadow:0 18px 56px rgba(24,33,45,.2);position:fixed;inset:0;z-index:1000;display:flex;justify-content:flex-end;pointer-events:none;color:var(--dfe-ink);font-family:var(--dsh-font-family,ui-sans-serif,system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif);letter-spacing:0}",
      ".dfe-backdrop{position:absolute;inset:0;border:0;background:rgba(20,29,41,.18);backdrop-filter:blur(1px);pointer-events:auto;cursor:default}",
      ".dfe-drawer{position:relative;z-index:1;display:flex;flex-direction:column;width:min(480px,calc(100vw - 52px));height:100%;background:var(--dfe-bg);box-shadow:var(--dfe-shadow);pointer-events:auto;border-left:1px solid var(--dfe-line);overflow:hidden;transition:width .2s ease}",
      ".dfe-overlay.is-expanded .dfe-drawer{width:min(760px,calc(100vw - 88px))}",
      ".dfe-drawer-head{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:16px 16px 12px;background:var(--dfe-card);border-bottom:1px solid var(--dfe-line)}",
      ".dfe-brand{display:flex;align-items:center;gap:10px;min-width:0}",
      ".dfe-brand-fish{display:grid;place-items:center;width:36px;height:36px;border-radius:12px;background:linear-gradient(145deg,#eaf7f4,#f8fbfd);border:1px solid #d8ebe6;font-size:20px;flex:none}",
      ".dfe-brand h2{margin:0;font-size:15px;line-height:1.25;font-weight:700}",
      ".dfe-brand-sub{display:flex;align-items:center;gap:5px;margin-top:4px;color:var(--dfe-ink3);font-size:11px;line-height:1.2}",
      ".dfe-status-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#a4adba;flex:none}",
      ".dfe-status-dot.is-ok{background:var(--dfe-accent);box-shadow:0 0 0 3px rgba(46,148,125,.12)}",
      ".dfe-status-dot.is-warn{background:var(--dfe-amber);box-shadow:0 0 0 3px rgba(187,129,33,.12)}",
      ".dfe-status-dot.is-bad{background:var(--dfe-red);box-shadow:0 0 0 3px rgba(199,88,94,.12)}",
      ".dfe-status-dot.is-muted{background:#a4adba}",
      ".dfe-head-tools{display:flex;align-items:center;gap:3px;flex:none}",
      ".dfe-icon-button{width:29px;height:29px;border:0;border-radius:8px;background:transparent;color:var(--dfe-ink2);font:inherit;font-size:17px;line-height:1;cursor:pointer;display:grid;place-items:center}",
      ".dfe-icon-button:hover{background:var(--dfe-card2);color:var(--dfe-ink)}",
      ".dfe-icon-button.is-close{font-size:21px}",
      ".dfe-tabs{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:8px 12px;background:var(--dfe-card);border-bottom:1px solid var(--dfe-line)}",
      ".dfe-budget-notice{display:flex;align-items:center;gap:8px;padding:7px 14px;border-bottom:1px solid #efdfb5;background:#fff8e5;color:#91651e;font-size:10.4px;line-height:1.35}.dfe-budget-notice b{font-size:10.4px;flex:none}.dfe-budget-notice span{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dfe-budget-notice em{font-style:normal;flex:none;opacity:.78}",
      ".dfe-tab{display:flex;align-items:center;justify-content:center;gap:5px;height:31px;border:0;border-radius:9px;background:transparent;color:var(--dfe-ink2);font:inherit;font-size:12px;font-weight:600;cursor:pointer}",
      ".dfe-tab:hover{background:var(--dfe-card2);color:var(--dfe-ink)}",
      ".dfe-tab.is-active{background:var(--dfe-accent-soft);color:#247560}",
      ".dfe-tab-count{display:inline-grid;place-items:center;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:rgba(46,148,125,.13);font-size:10px;font-variant-numeric:tabular-nums}",
      ".dfe-content{padding:12px;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;flex:1;min-height:0}",
      ".dfe-card{margin:0 0 11px;padding:14px;border-radius:14px;background:var(--dfe-card);border:1px solid var(--dfe-line);box-shadow:0 1px 2px rgba(25,35,50,.025)}",
      ".dfe-card-head{display:flex;align-items:center;gap:8px;margin-bottom:11px}",
      ".dfe-card-head h3{margin:0;font-size:12px;line-height:1.3;font-weight:700;color:var(--dfe-ink)}",
      ".dfe-card-head>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dfe-ink3);font-size:10.5px;font-weight:400}",
      ".dfe-now-card{background:linear-gradient(180deg,var(--dfe-card),color-mix(in srgb,var(--dfe-accent-soft) 38%,var(--dfe-card)))}",
      ".dfe-activity-line{display:flex;align-items:center;gap:7px;margin-bottom:9px;font-size:14px;line-height:1.45}",
      ".dfe-activity-line>span:last-child{color:var(--dfe-ink3);font-size:11px;font-weight:400}",
      ".dfe-chip-row{display:flex;flex-wrap:wrap;gap:5px;margin:6px 0}",
      ".dfe-chip{display:inline-flex;align-items:center;min-height:20px;padding:2px 7px;border:1px solid var(--dfe-line);border-radius:7px;background:var(--dfe-card2);color:var(--dfe-ink2);font-size:10.5px;line-height:1.35}",
      ".dfe-chip.is-feeling{background:#eef3ff;border-color:#dfe7fb;color:#3f63ae}",
      ".dfe-chip.is-extreme{background:#fff0ec;border-color:#f5d9d0;color:#a94e3f}",
      ".dfe-chip.is-event{background:#f2f0fb;border-color:#e4def5;color:#65509b}",
      ".dfe-chip.is-warn{background:#fff7e8;border-color:#f0e1bd;color:#966615}",
      ".dfe-chip.is-good{background:#ecf8f3;border-color:#d8ece3;color:#26745f}",
      ".dfe-chip.is-muted{color:var(--dfe-ink3)}",
      ".dfe-chip.is-up{background:#eef8f3;border-color:#d9eee3;color:#287562}",
      ".dfe-chip.is-down{background:#fff0f0;border-color:#f1dada;color:#ad5358}",
      ".dfe-spirit{margin-top:12px;padding-top:12px;border-top:1px solid color-mix(in srgb,var(--dfe-line) 75%,transparent)}",
      ".dfe-spirit-top{display:flex;align-items:baseline;gap:7px;margin-bottom:6px;font-size:11px;color:var(--dfe-ink2)}",
      ".dfe-spirit-top b{font-size:18px;color:var(--dfe-ink);font-variant-numeric:tabular-nums}",
      ".dfe-spirit-top em{font-style:normal;color:var(--dfe-accent);font-weight:600}",
      ".dfe-soft-track{position:relative;height:6px;border-radius:4px;background:#edf0f4;overflow:hidden}",
      ".dfe-soft-track i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,#66b9a4,#2e947d)}",
      ".dfe-small{margin:5px 0;color:var(--dfe-ink2);font-size:10.8px;line-height:1.55}",
      ".dfe-small.is-warn,.is-warn{color:var(--dfe-amber)}",
      ".dfe-muted{color:var(--dfe-ink3)!important;font-size:10.9px;line-height:1.55}",
      ".dfe-axis-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}",
      ".dfe-axis-card{padding:10px;border-radius:11px;background:var(--dfe-card2);border:1px solid color-mix(in srgb,var(--dfe-line) 78%,transparent);min-width:0}",
      ".dfe-axis-top{display:flex;align-items:baseline;justify-content:space-between;gap:6px}",
      ".dfe-axis-top span{color:var(--dfe-ink2);font-size:10.5px}",
      ".dfe-axis-top strong{font-size:13px;font-variant-numeric:tabular-nums}",
      ".dfe-axis-label{margin:2px 0 7px;font-size:12px;font-weight:650}",
      ".dfe-axis-track{position:relative;height:7px;border-radius:6px;background:#e9edf2;overflow:visible}",
      ".dfe-axis-fill{position:absolute;top:0;height:100%;border-radius:6px;background:#7a93be}",
      ".dfe-axis-fill.axis-valence{background:#5c8bd8}.dfe-axis-fill.axis-energy{background:#3b9a82}.dfe-axis-fill.axis-arousal{background:#d46d63}.dfe-axis-fill.axis-dominance{background:#9270c0}.dfe-axis-fill.axis-clinginess{background:#c6923e}.dfe-axis-fill.axis-trust{background:#4c9a70}",
      ".dfe-axis-center{position:absolute;top:-2px;width:1px;height:11px;background:#aeb7c3;z-index:2}",
      ".dfe-axis-dot{position:absolute;top:50%;width:7px;height:7px;border-radius:50%;background:#fff;border:1.5px solid #5e748f;transform:translate(-50%,-50%);z-index:3}",
      ".dfe-axis-note{min-height:28px;margin:5px 0 0;color:var(--dfe-ink3);font-size:9.7px;line-height:1.45}",
      ".dfe-round-summary{display:flex;align-items:center;gap:7px;margin-bottom:12px;color:var(--dfe-ink2);font-size:10.5px}",
      ".dfe-spacer{flex:1}",
      ".dfe-flow{display:flex;flex-direction:column;gap:0}",
      ".dfe-flow-step{display:grid;grid-template-columns:26px 1fr;gap:9px;padding:10px 0;border-bottom:1px solid color-mix(in srgb,var(--dfe-line) 72%,transparent)}",
      ".dfe-flow-step:first-child{padding-top:2px}.dfe-flow-step:last-child{border-bottom:0;padding-bottom:2px}",
      ".dfe-flow-index{display:grid;place-items:center;align-self:start;width:23px;height:23px;border-radius:8px;background:var(--dfe-card2);color:var(--dfe-ink3);font-size:9px;font-variant-numeric:tabular-nums}",
      ".dfe-flow-step.is-bad .dfe-flow-index{background:#fff0f0;color:var(--dfe-red)}.dfe-flow-step.is-warn .dfe-flow-index{background:#fff7e8;color:var(--dfe-amber)}",
      ".dfe-flow-body{padding-top:2px;min-width:0}",
      ".dfe-flow-body h4{margin:0 0 5px;font-size:11px;font-weight:700;color:var(--dfe-ink)}",
      ".dfe-flow-body p{margin:0;color:var(--dfe-ink2);font-size:11px;line-height:1.6}",
      ".dfe-quote{padding:8px 9px;margin:7px 0;border-left:2px solid var(--dfe-line);border-radius:0 8px 8px 0;background:var(--dfe-card2)}",
      ".dfe-quote.is-warm{border-left-color:#d5b071;background:#fffaf1}.dfe-quote.is-neutral{border-left-color:#c8d1df}",
      ".dfe-quote.is-inner{border-left-color:#b79bd8;background:linear-gradient(135deg,#fbf7ff,#fff9fc)}",
      ".dfe-quote-label{margin-bottom:3px;color:var(--dfe-ink3);font-size:9.5px}",
      ".dfe-quote p{margin:0;color:var(--dfe-ink);font-size:11.2px;line-height:1.65;white-space:pre-wrap;word-break:break-word}",
      ".dfe-beats{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}",
      ".dfe-action-final{display:flex;align-items:baseline;gap:6px;margin-bottom:4px}.dfe-action-final b{font-size:14px;color:var(--dfe-accent)}",
      ".dfe-event-line{display:flex;flex-wrap:wrap;gap:5px;margin:4px 0 7px}",
      ".dfe-usage-line{display:flex;flex-wrap:wrap;gap:5px 11px;color:var(--dfe-ink2);font-size:10.5px}",
      ".dfe-cost-panel{display:grid;gap:5px;margin:10px 0 12px;padding:9px 10px;border:1px solid var(--dfe-line);border-radius:10px;background:var(--dfe-card2)}",
      ".dfe-cost-line{display:flex;align-items:baseline;gap:7px;min-width:0;color:var(--dfe-ink2);font-size:10.5px}",
      ".dfe-cost-line b{min-width:78px;color:var(--dfe-ink);font-weight:650}.dfe-cost-line span{font-variant-numeric:tabular-nums;font-weight:650}.dfe-cost-line small{color:var(--dfe-ink3)}.dfe-cost-line em{margin-left:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dfe-amber);font-size:9px;font-style:normal}",
      ".dfe-cost-total{display:flex;align-items:baseline;gap:7px;padding-top:5px;border-top:1px dashed var(--dfe-line);color:var(--dfe-ink2);font-size:10px}.dfe-cost-total b{color:var(--dfe-ink);font-size:11px;font-variant-numeric:tabular-nums}.dfe-cost-total small{margin-left:auto;color:var(--dfe-ink3)}",
      ".dfe-round-cost-mini{max-width:148px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dfe-ink3);font-size:9px;font-variant-numeric:tabular-nums}",
      ".dfe-round-list{display:flex;flex-direction:column;gap:8px}",
      ".dfe-round{padding:0;border-radius:12px;background:var(--dfe-card2);overflow:hidden}",
      ".dfe-message{display:flex;margin:7px 2px}.dfe-message.is-user{justify-content:flex-start}.dfe-message.is-her{justify-content:flex-end}",
      ".dfe-bubble{max-width:88%;padding:8px 10px;border-radius:11px;font-size:11.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word}",
      ".dfe-message.is-user .dfe-bubble{background:var(--dfe-card);border:1px solid var(--dfe-line);border-top-left-radius:4px}",
      ".dfe-message.is-her .dfe-bubble{background:#eaf6f2;border:1px solid #d9ebe5;border-top-right-radius:4px}",
      ".dfe-round details{background:var(--dfe-card);border:1px solid var(--dfe-line);border-radius:12px;overflow:hidden}",
      ".dfe-round details>summary::-webkit-details-marker{display:none}",
      ".dfe-round-head{display:flex;align-items:center;gap:7px;padding:9px 10px;cursor:pointer;list-style:none;font-size:10.5px;color:var(--dfe-ink2)}",
      ".dfe-badge{padding:2px 6px;border-radius:6px;font-size:9.5px}.dfe-badge.is-ok{background:#e9f7f1;color:#28735f}.dfe-badge.is-bad{background:#fff0f0;color:#ad5358}.dfe-badge.is-warn{background:#fff7e8;color:#966615}.dfe-badge.is-muted{background:#eef1f4;color:#768191}",
      ".dfe-round-user{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dfe-ink)}",
      ".dfe-round-head time{color:var(--dfe-ink3);font-size:9.5px;font-variant-numeric:tabular-nums}",
      ".dfe-chevron{font-size:15px;color:var(--dfe-ink3);transform:rotate(90deg);transition:transform .15s}.dfe-round details[open] .dfe-chevron{transform:rotate(-90deg)}",
      ".dfe-round-detail{padding:0 10px 11px;border-top:1px solid var(--dfe-line)}",
      ".dfe-reply-missing{margin:9px 0;padding:7px 8px;border-radius:8px;background:#fff8eb;color:#986818;font-size:10px;line-height:1.5}",
      ".dfe-reply-source{margin:9px 0;color:var(--dfe-ink3);font-size:9.5px}",
      ".dfe-inner-details{margin:8px 0;border:1px solid var(--dfe-line);border-radius:9px;background:var(--dfe-card)}",
      ".dfe-inner-details>summary{display:flex;align-items:center;gap:7px;padding:8px 9px;cursor:pointer;list-style:none;color:var(--dfe-ink2);font-size:10.5px;font-weight:600}",
      ".dfe-inner-details>summary::-webkit-details-marker{display:none}.dfe-inner-details>summary>span{margin-left:auto;color:var(--dfe-ink3);font-weight:400}",
      ".dfe-axis-table{width:100%;border-collapse:collapse;margin:0 0 8px;font-size:9.5px;font-variant-numeric:tabular-nums}",
      ".dfe-axis-table th,.dfe-axis-table td{padding:5px 4px;border-top:1px solid var(--dfe-line);text-align:right}.dfe-axis-table th:first-child,.dfe-axis-table td:first-child{text-align:left}",
      ".dfe-axis-table th{color:var(--dfe-ink3);font-weight:500}.dfe-axis-table td.is-up{color:#28735f}.dfe-axis-table td.is-down{color:#ad5358}",
      ".dfe-list{display:flex;flex-direction:column;gap:7px}",
      ".dfe-list-item{padding:8px;border-radius:8px;background:var(--dfe-card2);border:1px solid color-mix(in srgb,var(--dfe-line) 72%,transparent)}",
      ".dfe-list-top{display:flex;flex-wrap:wrap;align-items:center;gap:5px}.dfe-list-top time{color:var(--dfe-ink3);font-size:9.5px}",
      ".dfe-list-item p{margin:5px 0;color:var(--dfe-ink2);font-size:10.7px;line-height:1.55;word-break:break-word}",
      ".dfe-list-quote{color:var(--dfe-ink)!important}",
      ".dfe-meta-line{display:flex;flex-wrap:wrap;gap:4px 9px;margin-top:4px;color:var(--dfe-ink3);font-size:9.2px}",
      ".dfe-groups{display:flex;flex-direction:column;gap:6px}.dfe-groups>.dfe-inner-details{margin:0}.dfe-groups>.dfe-inner-details>.dfe-list{padding:0 8px 8px}",
      ".dfe-empty{padding:8px;color:var(--dfe-ink3);font-size:10.5px;text-align:center}",
      ".dfe-background-main{margin:4px 0 9px}.dfe-background-activity{margin:0;color:var(--dfe-ink);font-size:12px;line-height:1.65;word-break:break-word}",
      ".dfe-chart-controls{display:flex;align-items:center;justify-content:space-between;gap:8px}.dfe-segment{display:inline-flex;padding:3px;border-radius:8px;background:var(--dfe-card2);border:1px solid var(--dfe-line)}",
      ".dfe-segment button{border:0;border-radius:6px;background:transparent;padding:4px 7px;color:var(--dfe-ink2);font:inherit;font-size:9.5px;cursor:pointer}.dfe-segment button.is-active{background:var(--dfe-card);color:var(--dfe-ink);box-shadow:0 1px 2px rgba(20,30,45,.08)}",
      ".dfe-chart-count{color:var(--dfe-ink3);font-size:9.5px}",
      ".dfe-axis-picker{display:flex;flex-wrap:wrap;gap:4px;margin:8px 0}.dfe-axis-picker button{border:1px solid var(--dfe-line);border-radius:7px;background:var(--dfe-card);padding:3px 7px;color:var(--dfe-ink2);font:inherit;font-size:9.5px;cursor:pointer}.dfe-axis-picker button.is-active{background:var(--dfe-accent-soft);border-color:#cfe8df;color:#247560;font-weight:600}",
      ".dfe-chart-card{padding:9px 8px 7px;border-radius:10px;background:var(--dfe-card2);border:1px solid var(--dfe-line)}",
      ".dfe-chart-title{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:0 5px 4px}.dfe-chart-title b{font-size:11px}.dfe-chart-title span{color:var(--dfe-ink3);font-size:9.5px}",
      ".dfe-chart{display:block;width:100%;height:auto;overflow:visible}.dfe-chart-grid{stroke:#dce2ea;stroke-width:1;stroke-dasharray:3 4}.dfe-chart-path{fill:none;stroke:#5c8bd8;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.dfe-chart-path.axis-energy{stroke:#3b9a82}.dfe-chart-path.axis-arousal{stroke:#d46d63}.dfe-chart-path.axis-dominance{stroke:#9270c0}.dfe-chart-path.axis-clinginess{stroke:#c6923e}.dfe-chart-path.axis-trust{stroke:#4c9a70}.dfe-chart-dot{fill:#fff;stroke:#5c8bd8;stroke-width:2}",
      ".dfe-chart-foot{display:flex;justify-content:space-between;gap:6px;padding:0 6px;color:var(--dfe-ink3);font-size:8.8px}.dfe-chart-foot span:nth-child(2){text-align:center}.dfe-chart-note{margin:7px 0 0;color:var(--dfe-ink3);font-size:9.4px;line-height:1.5}",
      ".dfe-kv-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}.dfe-kv{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:7px 8px;border-radius:8px;background:var(--dfe-card2);font-size:9.8px}.dfe-kv span{color:var(--dfe-ink3)}.dfe-kv strong{max-width:62%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dfe-ink);font-weight:600;text-align:right}",
      ".dfe-health-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:8px}.dfe-health{display:grid;grid-template-columns:auto 1fr;gap:2px 6px;align-items:center;padding:8px;border-radius:9px;background:var(--dfe-card2);font-size:9.5px}.dfe-health .dfe-status-dot{grid-row:span 2}.dfe-health span{color:var(--dfe-ink3)}.dfe-health b{font-size:11px}",
      ".dfe-section-intro{margin:0 0 10px;color:var(--dfe-ink2);font-size:10.5px;line-height:1.65}",
      ".dfe-warning{padding:8px 9px;margin:0 0 9px;border-radius:8px;background:#fff7e8;border:1px solid #f0e1bd;color:#966615;font-size:10px;line-height:1.55}",
      ".dfe-source-note p{margin:5px 0;color:var(--dfe-ink2);font-size:10.5px;line-height:1.6}.dfe-limit-list{margin:7px 0 0;padding-left:16px;color:var(--dfe-ink3);font-size:9.7px;line-height:1.6}",
      ".dfe-offline{display:flex;align-items:center;gap:8px;padding:6px 12px;background:#fff7e8;color:#966615;font-size:10px;border-bottom:1px solid #f0e1bd}.dfe-offline button{margin-left:auto;border:1px solid #e6ce97;border-radius:6px;background:#fff;color:#966615;font:inherit;font-size:10px;padding:3px 8px;cursor:pointer}",
      ".dfe-loading{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:260px;color:var(--dfe-ink3);font-size:11px}.dfe-loading span{font-size:32px}.dfe-loading p{margin:9px 0}.dfe-loading button{border:1px solid var(--dfe-line);border-radius:8px;background:var(--dfe-card);color:var(--dfe-ink2);font:inherit;font-size:10.5px;padding:5px 10px;cursor:pointer}",
      ".dfe-drawer-foot{display:flex;justify-content:space-between;gap:10px;padding:8px 14px;border-top:1px solid var(--dfe-line);background:var(--dfe-card);color:var(--dfe-ink3);font-size:9px}",
      "@media (prefers-color-scheme:dark){.dfe-overlay{--dfe-bg:#151a21;--dfe-card:#1c232c;--dfe-card2:#202933;--dfe-ink:#e7edf5;--dfe-ink2:#aab5c3;--dfe-ink3:#748191;--dfe-line:#2b3541;--dfe-accent:#4eb29a;--dfe-accent-soft:#18382f;--dfe-shadow:0 18px 60px rgba(0,0,0,.5)}.dfe-brand-fish{background:#1d322f;border-color:#2b4a43}.dfe-chip.is-feeling{background:#202d49;border-color:#2b3c61;color:#9db8ef}.dfe-chip.is-extreme{background:#3b2522;border-color:#57322d;color:#efaaa0}.dfe-chip.is-event{background:#2d2940;border-color:#403852;color:#c2b3e8}.dfe-chip.is-warn{background:#372d1d;border-color:#55442a;color:#dfbd78}.dfe-chip.is-good,.dfe-chip.is-up{background:#1d342d;border-color:#2e4c41;color:#85cdb7}.dfe-chip.is-down{background:#392426;border-color:#563235;color:#e9a1a5}.dfe-quote.is-warm{background:#29251d;border-left-color:#8c7144}.dfe-message.is-her .dfe-bubble{background:#19332c;border-color:#2a4a40}.dfe-axis-track,.dfe-soft-track{background:#2b333d}.dfe-axis-table th{border-color:#2b3541}.dfe-chart-grid{stroke:#313c48}.dfe-offline{background:#382d19;border-color:#564528;color:#e1bd78}.dfe-offline button{background:#211c15;border-color:#5d4b2e;color:#e1bd78}.dfe-warning{background:#382d19;border-color:#564528;color:#e1bd78}.dfe-reply-missing{background:#372d1d;color:#dfbd78}.dfe-icon-button:hover,.dfe-tab:hover{background:#252e38}}",
      "html[data-theme='dark'] .dfe-overlay,body[data-theme='dark'] .dfe-overlay,html.dark .dfe-overlay{--dfe-bg:#151a21;--dfe-card:#1c232c;--dfe-card2:#202933;--dfe-ink:#e7edf5;--dfe-ink2:#aab5c3;--dfe-ink3:#748191;--dfe-line:#2b3541;--dfe-accent:#4eb29a;--dfe-accent-soft:#18382f;--dfe-shadow:0 18px 60px rgba(0,0,0,.5)}",
      "body[data-ds-dark-theme] .dfe-overlay{--dfe-bg:#151a21;--dfe-card:#1c232c;--dfe-card2:#202933;--dfe-ink:#e7edf5;--dfe-ink2:#aab5c3;--dfe-ink3:#748191;--dfe-line:#2b3541;--dfe-accent:#4eb29a;--dfe-accent-soft:#18382f;--dfe-shadow:0 18px 60px rgba(0,0,0,.5)}",
      "body[data-ds-dark-theme] .dfe-brand-fish{background:#1d322f;border-color:#2b4a43}",
      "body[data-ds-dark-theme] .dfe-status-dot,body[data-ds-dark-theme] .dfe-status-dot.is-muted{background:#748191}",
      "body[data-ds-dark-theme] .dfe-tab.is-active,body[data-ds-dark-theme] .dfe-axis-picker button.is-active{color:#85cdb7}",
      "body[data-ds-dark-theme] .dfe-chip.is-feeling{background:#202d49;border-color:#2b3c61;color:#9db8ef}",
      "body[data-ds-dark-theme] .dfe-chip.is-extreme{background:#3b2522;border-color:#57322d;color:#efaaa0}",
      "body[data-ds-dark-theme] .dfe-chip.is-event{background:#2d2940;border-color:#403852;color:#c2b3e8}",
      "body[data-ds-dark-theme] .dfe-chip.is-warn{background:#372d1d;border-color:#55442a;color:#dfbd78}",
      "body[data-ds-dark-theme] .dfe-chip.is-good,body[data-ds-dark-theme] .dfe-chip.is-up{background:#1d342d;border-color:#2e4c41;color:#85cdb7}",
      "body[data-ds-dark-theme] .dfe-chip.is-down{background:#392426;border-color:#563235;color:#e9a1a5}",
      "body[data-ds-dark-theme] .dfe-flow-step.is-bad .dfe-flow-index{background:#392426;color:#e9a1a5}",
      "body[data-ds-dark-theme] .dfe-flow-step.is-warn .dfe-flow-index{background:#372d1d;color:#dfbd78}",
      "body[data-ds-dark-theme] .dfe-quote.is-warm{background:#29251d;border-left-color:#8c7144}",
      "body[data-ds-dark-theme] .dfe-message.is-her .dfe-bubble{background:#19332c;border-color:#2a4a40}",
      "body[data-ds-dark-theme] .dfe-badge.is-ok{background:#1d342d;color:#85cdb7}",
      "body[data-ds-dark-theme] .dfe-badge.is-bad{background:#392426;color:#e9a1a5}",
      "body[data-ds-dark-theme] .dfe-badge.is-warn{background:#372d1d;color:#dfbd78}",
      "body[data-ds-dark-theme] .dfe-badge.is-muted{background:#252d36;color:#94a2b3}",
      "body[data-ds-dark-theme] .dfe-axis-track,body[data-ds-dark-theme] .dfe-soft-track{background:#2b333d}",
      "body[data-ds-dark-theme] .dfe-axis-center{background:#566575}",
      "body[data-ds-dark-theme] .dfe-axis-dot{background:#1c232c;border-color:#91a4bb}",
      "body[data-ds-dark-theme] .dfe-axis-table th{border-color:#2b3541}",
      "body[data-ds-dark-theme] .dfe-axis-table td.is-up{color:#85cdb7}",
      "body[data-ds-dark-theme] .dfe-axis-table td.is-down{color:#e9a1a5}",
      "body[data-ds-dark-theme] .dfe-chart-grid{stroke:#313c48}",
      "body[data-ds-dark-theme] .dfe-chart-dot{fill:#1c232c}",
      "body[data-ds-dark-theme] .dfe-offline{background:#382d19;border-color:#564528;color:#e1bd78}",
      "body[data-ds-dark-theme] .dfe-offline button{background:#211c15;border-color:#5d4b2e;color:#e1bd78}",
      "body[data-ds-dark-theme] .dfe-warning{background:#382d19;border-color:#564528;color:#e1bd78}",
      "body[data-ds-dark-theme] .dfe-reply-missing{background:#372d1d;color:#dfbd78}",
      "@media (max-width:760px){.dfe-header-label{display:none}.dfe-drawer{width:calc(100vw - 24px)}.dfe-overlay.is-expanded .dfe-drawer{width:calc(100vw - 24px)}}",
      ".dfe-overlay{--dfe-sea-deep:#071d31;--dfe-sea-mid:#0d4158;--dfe-sea-soft:#176270;--dfe-aqua:#7ce4d2;--dfe-aqua-strong:#48cbb4;--dfe-pearl-glow:rgba(142,242,225,.2);--dfe-glass-edge:rgba(42,111,128,.14);--dfe-card-lift:0 10px 30px rgba(13,55,72,.075),inset 0 1px 0 rgba(255,255,255,.94);--dfe-deep-shadow:-24px 0 80px rgba(3,25,38,.3)}",
      ".dfe-drawer{width:min(520px,calc(100vw - 44px));border-left:1px solid rgba(115,220,210,.25);border-radius:24px 0 0 24px;box-shadow:var(--dfe-deep-shadow);isolation:isolate;background:var(--dfe-bg)}",
      ".dfe-overlay.is-expanded .dfe-drawer{width:min(820px,calc(100vw - 72px))}",
      ".dfe-drawer::before{content:'';position:absolute;inset:0;z-index:0;pointer-events:none;background:radial-gradient(ellipse at 110% 10%,rgba(106,227,210,.12),transparent 36%),radial-gradient(ellipse at -15% 92%,rgba(74,134,184,.09),transparent 34%)}",
      ".dfe-drawer>*{position:relative;z-index:1}",
      ".dfe-drawer-head{min-height:78px;padding:18px 18px 16px 20px;overflow:hidden;border-bottom:1px solid rgba(130,232,220,.22);background:radial-gradient(circle at 16% -25%,rgba(191,255,244,.24),transparent 38%),radial-gradient(circle at 94% 18%,rgba(74,220,204,.2),transparent 33%),linear-gradient(122deg,var(--dfe-sea-deep) 0%,var(--dfe-sea-mid) 57%,var(--dfe-sea-soft) 100%);box-shadow:inset 0 -1px 0 rgba(0,0,0,.14)}",
      ".dfe-drawer-head::before{content:'';position:absolute;right:-60px;top:-92px;width:250px;height:250px;border-radius:50%;border:1px solid rgba(159,239,229,.12);box-shadow:0 0 0 24px rgba(131,232,218,.035),0 0 0 52px rgba(131,232,218,.025);pointer-events:none}",
      ".dfe-drawer-head::after{content:'';position:absolute;left:20px;right:20px;bottom:0;height:1px;background:linear-gradient(90deg,transparent,rgba(120,235,218,.62),transparent);pointer-events:none}",
      ".dfe-brand{gap:12px;position:relative;z-index:1}",
      ".dfe-brand-fish{width:42px;height:42px;border-radius:50%;border-color:rgba(212,255,249,.72);font-size:23px;background:radial-gradient(circle at 35% 25%,#ffffff 0%,#e9fffb 45%,#a6e4dc 100%);box-shadow:0 0 0 4px rgba(187,255,244,.1),0 8px 22px rgba(1,21,34,.28),inset 0 1px 0 #fff;text-shadow:0 2px 3px rgba(10,67,78,.18)}",
      ".dfe-brand h2{color:#f6fffe;font-size:17px;letter-spacing:.025em;text-shadow:0 2px 8px rgba(0,18,30,.24)}",
      ".dfe-brand-sub{margin-top:6px;color:rgba(211,242,240,.78);font-size:11.5px;letter-spacing:.01em}",
      ".dfe-drawer-head .dfe-status-dot.is-ok{background:#6be7cd;box-shadow:0 0 0 3px rgba(107,231,205,.13),0 0 12px rgba(107,231,205,.72)}",
      ".dfe-head-tools{gap:5px;position:relative;z-index:1}",
      ".dfe-icon-button{width:33px;height:33px;border-radius:50%;border:1px solid rgba(195,244,238,.13);background:rgba(224,255,250,.065);color:rgba(229,252,249,.8);font-size:16px;transition:transform .16s ease,background .16s ease,border-color .16s ease,color .16s ease}",
      ".dfe-icon-button:hover{transform:translateY(-1px);background:rgba(224,255,250,.15);border-color:rgba(195,244,238,.3);color:#fff}",
      ".dfe-icon-button:active{transform:translateY(1px) scale(.96)}",
      ".dfe-icon-button.is-close:hover{background:rgba(255,177,168,.16);border-color:rgba(255,177,168,.28)}",
      ".dfe-tabs{grid-template-columns:repeat(4,minmax(0,1fr));gap:7px;padding:9px 14px 12px;border-bottom:1px solid rgba(113,218,207,.17);background:radial-gradient(ellipse at 85% 130%,rgba(78,202,186,.2),transparent 44%),linear-gradient(180deg,#0a344b,#0b3d51)}",
      ".dfe-tab{height:36px;border:1px solid rgba(204,251,245,.09);border-radius:999px;color:rgba(217,242,241,.74);font-size:12.2px;font-weight:650;letter-spacing:.02em;transition:transform .16s ease,background .16s ease,color .16s ease,border-color .16s ease,box-shadow .16s ease}",
      ".dfe-tab:hover{transform:translateY(-1px);background:rgba(220,255,250,.1);border-color:rgba(204,251,245,.18);color:#f2fffd}",
      ".dfe-tab.is-active{color:#0b4651;border-color:rgba(235,255,252,.86);background:linear-gradient(135deg,rgba(255,255,255,.98),rgba(206,247,240,.95));box-shadow:0 5px 16px rgba(0,22,35,.23),inset 0 1px 0 #fff;transform:translateY(-1px)}",
      ".dfe-tab-count{min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:rgba(134,238,222,.18);color:inherit;font-size:10px}",
      ".dfe-tab.is-active .dfe-tab-count{background:rgba(20,126,123,.12)}",
      ".dfe-content{padding:15px 15px 22px;background:radial-gradient(circle at 100% 0%,rgba(73,191,173,.09),transparent 30%),radial-gradient(circle at 0% 100%,rgba(70,126,176,.065),transparent 32%),linear-gradient(180deg,var(--dfe-bg),color-mix(in srgb,var(--dfe-bg) 88%,#d8eff0))}",
      ".dfe-content::-webkit-scrollbar{width:10px}.dfe-content::-webkit-scrollbar-track{background:transparent}.dfe-content::-webkit-scrollbar-thumb{border:3px solid transparent;border-radius:999px;background:rgba(37,129,132,.25);background-clip:padding-box}.dfe-content::-webkit-scrollbar-thumb:hover{background:rgba(37,129,132,.4);background-clip:padding-box}",
      ".dfe-card{position:relative;overflow:hidden;margin-bottom:14px;padding:16px;border-radius:18px;border:1px solid var(--dfe-glass-edge);background:linear-gradient(145deg,color-mix(in srgb,var(--dfe-card) 96%,transparent),color-mix(in srgb,var(--dfe-card) 84%,transparent));box-shadow:var(--dfe-card-lift);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}",
      ".dfe-card::after{content:'';position:absolute;right:-28px;top:-48px;width:150px;height:110px;border-radius:50%;background:radial-gradient(ellipse,rgba(128,231,215,.09),transparent 68%);pointer-events:none}",
      ".dfe-card>*{position:relative;z-index:1}",
      ".dfe-card-head{gap:9px;margin-bottom:13px}",
      ".dfe-card-head::before{content:'';width:3px;height:15px;border-radius:99px;background:linear-gradient(180deg,var(--dfe-aqua-strong),#377ab2);box-shadow:0 0 9px rgba(72,203,180,.25);flex:none}",
      ".dfe-card-head h3{font-size:13px;letter-spacing:.025em}",
      ".dfe-card-head>span{color:var(--dfe-ink3);font-size:11px}",
      ".dfe-now-card{border-color:rgba(53,167,153,.2);background:radial-gradient(circle at 106% -8%,rgba(78,211,188,.2),transparent 38%),linear-gradient(145deg,color-mix(in srgb,var(--dfe-card) 98%,transparent),color-mix(in srgb,var(--dfe-accent-soft) 22%,var(--dfe-card)));box-shadow:0 13px 34px rgba(14,75,83,.1),inset 0 1px 0 rgba(255,255,255,.95)}",
      ".dfe-now-card::before{content:'≈';position:absolute;right:16px;top:-28px;color:rgba(65,182,168,.075);font:160px/1 Georgia,serif;transform:rotate(-8deg);pointer-events:none}",
      ".dfe-activity-line{gap:9px;margin-bottom:11px;font-size:15px}.dfe-activity-line>b{font-weight:750;letter-spacing:.01em}.dfe-activity-line>span:last-child{font-size:11.5px}",
      ".dfe-chip-row{gap:7px;margin:8px 0}",
      ".dfe-chip{min-height:23px;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:550;line-height:1.35;box-shadow:inset 0 1px 0 rgba(255,255,255,.42)}",
      ".dfe-spirit{margin-top:14px;padding-top:14px;border-top-color:color-mix(in srgb,var(--dfe-line) 72%,transparent)}",
      ".dfe-spirit-top{gap:8px;margin-bottom:8px;font-size:11.5px}.dfe-spirit-top b{font-size:20px;letter-spacing:-.02em}.dfe-spirit-top em{padding:2px 7px;border-radius:999px;background:var(--dfe-accent-soft);font-size:10.5px}",
      ".dfe-soft-track{height:8px;border:1px solid color-mix(in srgb,var(--dfe-line) 62%,transparent);background:color-mix(in srgb,var(--dfe-ink) 8%,transparent);box-shadow:inset 0 1px 2px rgba(7,36,49,.08)}",
      ".dfe-soft-track i{background:linear-gradient(90deg,#57cdb7,#1d9989 72%,#306fa8);box-shadow:0 0 12px rgba(62,194,172,.24),inset 0 1px 0 rgba(255,255,255,.35)}",
      ".dfe-small{margin:6px 0;font-size:11.3px;line-height:1.65}.dfe-muted{font-size:11.2px;line-height:1.62}",
      ".dfe-axis-grid{gap:10px}",
      ".dfe-axis-card{padding:12px;border-radius:14px;border-color:color-mix(in srgb,var(--dfe-line) 82%,transparent);background:linear-gradient(145deg,color-mix(in srgb,var(--dfe-card2) 94%,transparent),color-mix(in srgb,var(--dfe-card) 72%,transparent));box-shadow:inset 0 1px 0 rgba(255,255,255,.55),0 4px 12px rgba(18,70,88,.035)}",
      ".dfe-axis-top span{font-size:11px}.dfe-axis-top strong{font-size:14.5px;font-weight:750;color:var(--dfe-ink)}",
      ".dfe-axis-label{margin:3px 0 9px;font-size:12.7px;font-weight:700;letter-spacing:.015em}",
      ".dfe-axis-track{height:8px;border:1px solid color-mix(in srgb,var(--dfe-line) 52%,transparent);background:color-mix(in srgb,var(--dfe-ink) 7%,transparent);box-shadow:inset 0 1px 2px rgba(11,41,55,.07)}",
      ".dfe-axis-fill{box-shadow:0 0 10px color-mix(in srgb,currentColor 24%,transparent),inset 0 1px 0 rgba(255,255,255,.32)}",
      ".dfe-axis-center{width:1.5px;background:color-mix(in srgb,var(--dfe-ink) 24%,transparent)}",
      ".dfe-axis-dot{width:10px;height:10px;border-width:2px;border-color:color-mix(in srgb,var(--dfe-ink2) 78%,white);background:var(--dfe-card);box-shadow:0 1px 5px rgba(9,41,54,.25)}",
      ".dfe-axis-note{min-height:31px;margin-top:7px;font-size:10.5px;line-height:1.55}",
      ".dfe-round-summary{margin-bottom:14px;font-size:11.2px}",
      ".dfe-flow-step{grid-template-columns:30px 1fr;gap:11px;padding:13px 0;border-bottom-color:color-mix(in srgb,var(--dfe-line) 66%,transparent)}",
      ".dfe-flow-index{width:27px;height:27px;border-radius:9px;border:1px solid color-mix(in srgb,var(--dfe-line) 75%,transparent);background:linear-gradient(145deg,var(--dfe-card2),color-mix(in srgb,var(--dfe-accent-soft) 28%,var(--dfe-card2)));color:var(--dfe-ink2);font-size:9.5px;font-weight:700}",
      ".dfe-flow-body h4{margin-bottom:6px;font-size:11.8px;letter-spacing:.015em}.dfe-flow-body p{font-size:11.4px;line-height:1.68}",
      ".dfe-quote{padding:9px 11px;margin:8px 0;border-left-width:3px;border-radius:0 11px 11px 0}",
      ".dfe-quote-label{margin-bottom:4px;font-size:10px;font-weight:600;letter-spacing:.03em}.dfe-quote p{font-size:11.7px;line-height:1.7}",
      ".dfe-action-final b{font-size:15px;letter-spacing:.01em}",
      ".dfe-round-list{gap:11px}.dfe-round{background:transparent}",
      ".dfe-message{margin:9px 2px}.dfe-bubble{padding:9px 11px;border-radius:13px;font-size:11.8px;line-height:1.68;box-shadow:0 3px 10px rgba(10,50,68,.045)}",
      ".dfe-round details{border-radius:14px;box-shadow:0 5px 16px rgba(13,63,78,.055)}",
      ".dfe-round-head{padding:10px 11px;font-size:11px}.dfe-badge{padding:3px 7px;border-radius:999px;font-size:10px;font-weight:650}",
      ".dfe-round-detail{padding:0 11px 12px}.dfe-inner-details{border-radius:11px;margin:9px 0}.dfe-inner-details>summary{padding:9px 10px;font-size:11px}",
      ".dfe-axis-table{font-size:10.2px}.dfe-axis-table th,.dfe-axis-table td{padding:6px 4px}",
      ".dfe-list{gap:8px}.dfe-list-item{padding:9px 10px;border-radius:10px;box-shadow:inset 0 1px 0 rgba(255,255,255,.38)}.dfe-list-item p{font-size:11.2px;line-height:1.62}",
      ".dfe-meta-line{gap:5px 10px;font-size:9.8px}.dfe-empty{padding:12px;font-size:11px}",
      ".dfe-chart-controls{gap:10px}.dfe-segment{padding:3px;border-radius:999px}.dfe-segment button{padding:5px 9px;border-radius:999px;font-size:10.2px}",
      ".dfe-chart-count{font-size:10.2px}.dfe-axis-picker{gap:6px;margin:10px 0}.dfe-axis-picker button{padding:5px 9px;border-radius:999px;font-size:10.2px;transition:background .15s ease,color .15s ease,border-color .15s ease}",
      ".dfe-chart-card{padding:12px 10px 9px;border-radius:14px;background:linear-gradient(160deg,color-mix(in srgb,var(--dfe-card2) 88%,transparent),color-mix(in srgb,var(--dfe-accent-soft) 16%,var(--dfe-card)));box-shadow:inset 0 1px 0 rgba(255,255,255,.62)}",
      ".dfe-chart-title{padding:0 6px 7px}.dfe-chart-title b{font-size:12px}.dfe-chart-title span{font-size:10.2px}",
      ".dfe-chart-path{stroke-width:2.6;filter:drop-shadow(0 2px 3px rgba(54,111,158,.22))}.dfe-chart-dot{stroke-width:2.4;filter:drop-shadow(0 1px 3px rgba(32,94,142,.25))}",
      ".dfe-chart-foot{padding:2px 7px 0;font-size:9.5px}.dfe-chart-note{margin-top:9px;font-size:10px}",
      ".dfe-kv-grid{gap:8px}.dfe-kv{padding:8px 9px;border-radius:10px;font-size:10.3px}.dfe-health-grid{gap:8px;margin-bottom:10px}.dfe-health{padding:10px;border-radius:11px;font-size:10px}",
      ".dfe-section-intro{margin-bottom:12px;font-size:11.2px;line-height:1.72}",
      ".dfe-offline{padding:8px 15px;font-size:10.6px}.dfe-offline button{border-radius:999px;padding:4px 9px}",
      ".dfe-loading{min-height:300px}.dfe-loading span{font-size:42px;filter:drop-shadow(0 8px 14px rgba(21,102,105,.2));animation:dfe-fish-float 2.4s ease-in-out infinite}.dfe-loading p{font-size:12px;letter-spacing:.03em}.dfe-loading button{border-radius:999px;padding:6px 12px}",
      ".dfe-drawer-foot{padding:9px 16px;border-top:1px solid rgba(116,221,208,.17);background:linear-gradient(90deg,#092a40,#0a3b4e);color:rgba(207,239,237,.68);font-size:9.5px;letter-spacing:.015em}",
      "@keyframes dfe-fish-float{0%,100%{transform:translateY(0) rotate(-2deg)}50%{transform:translateY(-7px) rotate(2deg)}}",
      "@media (prefers-reduced-motion:reduce){.dfe-loading span{animation:none}.dfe-tab,.dfe-icon-button,.dfe-axis-picker button{transition:none}}",
      "@media (max-width:760px){.dfe-drawer,.dfe-overlay.is-expanded .dfe-drawer{width:calc(100vw - 18px);border-radius:18px 0 0 18px}.dfe-drawer-head{min-height:72px;padding:15px 14px 14px 16px}.dfe-brand h2{font-size:15.5px}.dfe-brand-fish{width:38px;height:38px;font-size:20px}.dfe-tabs{gap:5px;padding:8px 10px 10px}.dfe-tab{height:34px;font-size:11.5px}.dfe-content{padding:12px 11px 18px}.dfe-card{padding:14px;border-radius:16px}.dfe-axis-grid{gap:8px}.dfe-axis-card{padding:10px}.dfe-kv-grid{gap:6px}.dfe-health-grid{grid-template-columns:1fr 1fr}.dfe-drawer-foot{padding:8px 12px}}",
      "@media (prefers-color-scheme:dark){.dfe-overlay{--dfe-pearl-glow:rgba(83,221,197,.14);--dfe-glass-edge:rgba(100,196,190,.14);--dfe-card-lift:0 10px 30px rgba(0,0,0,.17),inset 0 1px 0 rgba(255,255,255,.035);--dfe-deep-shadow:-24px 0 86px rgba(0,0,0,.48)}.dfe-drawer-head{background:radial-gradient(circle at 16% -25%,rgba(121,244,224,.13),transparent 38%),radial-gradient(circle at 94% 18%,rgba(67,205,187,.14),transparent 33%),linear-gradient(122deg,#061521,#092c3d 57%,#0b4a50)}.dfe-tabs{background:radial-gradient(ellipse at 85% 130%,rgba(70,194,177,.13),transparent 44%),linear-gradient(180deg,#082637,#092f40)}.dfe-content{background:radial-gradient(circle at 100% 0%,rgba(67,190,170,.065),transparent 30%),radial-gradient(circle at 0% 100%,rgba(63,116,165,.055),transparent 32%),linear-gradient(180deg,var(--dfe-bg),#0f2229)}.dfe-brand-fish{background:radial-gradient(circle at 35% 25%,#effffd 0%,#bde3df 50%,#6c9e9d 100%)}.dfe-card{background:linear-gradient(145deg,rgba(29,45,56,.94),rgba(20,35,45,.88))}.dfe-card::after{background:radial-gradient(ellipse,rgba(92,218,199,.055),transparent 68%)}.dfe-now-card{background:radial-gradient(circle at 106% -8%,rgba(64,209,183,.11),transparent 38%),linear-gradient(145deg,rgba(28,50,57,.97),rgba(18,42,47,.92))}.dfe-axis-card{background:linear-gradient(145deg,rgba(34,52,63,.92),rgba(22,40,50,.82))}.dfe-chart-card{background:linear-gradient(160deg,rgba(31,49,59,.92),rgba(19,42,49,.86))}.dfe-axis-fill{box-shadow:0 0 10px rgba(92,219,198,.14),inset 0 1px 0 rgba(255,255,255,.2)}.dfe-axis-dot{background:#1b303c}.dfe-drawer-foot{background:linear-gradient(90deg,#061c2a,#082d3b);color:rgba(196,229,227,.62)}}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-overlay{--dfe-pearl-glow:rgba(83,221,197,.14);--dfe-glass-edge:rgba(100,196,190,.14);--dfe-card-lift:0 10px 30px rgba(0,0,0,.17),inset 0 1px 0 rgba(255,255,255,.035);--dfe-deep-shadow:-24px 0 86px rgba(0,0,0,.48)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-drawer-head{background:radial-gradient(circle at 16% -25%,rgba(121,244,224,.13),transparent 38%),radial-gradient(circle at 94% 18%,rgba(67,205,187,.14),transparent 33%),linear-gradient(122deg,#061521,#092c3d 57%,#0b4a50)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-tabs{background:radial-gradient(ellipse at 85% 130%,rgba(70,194,177,.13),transparent 44%),linear-gradient(180deg,#082637,#092f40)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-content{background:radial-gradient(circle at 100% 0%,rgba(67,190,170,.065),transparent 30%),radial-gradient(circle at 0% 100%,rgba(63,116,165,.055),transparent 32%),linear-gradient(180deg,var(--dfe-bg),#0f2229)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-card{background:linear-gradient(145deg,rgba(29,45,56,.94),rgba(20,35,45,.88))}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-now-card{background:radial-gradient(circle at 106% -8%,rgba(64,209,183,.11),transparent 38%),linear-gradient(145deg,rgba(28,50,57,.97),rgba(18,42,47,.92))}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-axis-card{background:linear-gradient(145deg,rgba(34,52,63,.92),rgba(22,40,50,.82))}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-chart-card{background:linear-gradient(160deg,rgba(31,49,59,.92),rgba(19,42,49,.86))}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-axis-dot{background:#1b303c}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-drawer-foot{background:linear-gradient(90deg,#061c2a,#082d3b);color:rgba(196,229,227,.62)}",
      ".dfe-overlay{--dfe-accent:#df7fa7;--dfe-accent-soft:#fff0f5;--dfe-aqua-strong:#f49dbc;--dfe-glass-edge:rgba(218,137,168,.18);--dfe-card-lift:0 12px 32px rgba(146,94,123,.105),inset 0 1px 0 rgba(255,255,255,.98);--dfe-deep-shadow:-24px 0 76px rgba(67,49,91,.23);--dfe-cute-pink:#ffabc7;--dfe-cute-pink-deep:#e783aa;--dfe-cute-blue:#779fe2;--dfe-cute-lilac:#a896df;--dfe-cute-cream:#fffaf8;--dfe-cute-berry:#5d4058}",
      ".dfe-drawer{border-left:1px solid rgba(255,193,215,.42);border-radius:28px 0 0 28px;background:var(--dfe-cute-cream);box-shadow:var(--dfe-deep-shadow)}",
      ".dfe-drawer::before{background:radial-gradient(circle at 102% 8%,rgba(255,177,204,.17),transparent 27%),radial-gradient(circle at -8% 88%,rgba(129,169,232,.14),transparent 31%),radial-gradient(circle at 82% 52%,rgba(255,255,255,.42),transparent 20%)}",
      ".dfe-drawer-head{min-height:82px;border-bottom:1px solid rgba(255,212,226,.54);background:radial-gradient(circle at 14% -28%,rgba(255,255,255,.62),transparent 37%),radial-gradient(circle at 92% 16%,rgba(255,206,225,.4),transparent 34%),linear-gradient(122deg,#596dbb 0%,#8587d2 48%,#e69ab8 100%);box-shadow:0 5px 18px rgba(112,78,133,.15),inset 0 -1px 0 rgba(255,255,255,.12)}",
      ".dfe-drawer-head::before{right:-52px;top:-86px;border-color:rgba(255,255,255,.25);box-shadow:0 0 0 23px rgba(255,255,255,.07),0 0 0 50px rgba(255,255,255,.045)}",
      ".dfe-drawer-head::after{background:linear-gradient(90deg,transparent,rgba(255,255,255,.75),rgba(255,211,229,.7),transparent)}",
      ".dfe-brand-fish{width:45px;height:45px;border:2px solid rgba(255,255,255,.92);background:radial-gradient(circle at 34% 24%,#fff 0%,#fff5f8 40%,#ffd9e7 100%);box-shadow:0 0 0 5px rgba(255,255,255,.13),0 8px 20px rgba(88,58,112,.2);transform:rotate(-4deg)}",
      ".dfe-brand h2{color:#fffdfd;font-size:18px;font-weight:800;letter-spacing:.035em;text-shadow:0 2px 8px rgba(79,49,98,.22)}",
      ".dfe-brand-sub{color:rgba(255,248,251,.9);font-size:11.7px}.dfe-drawer-head .dfe-status-dot.is-ok{background:#fff1f7;box-shadow:0 0 0 3px rgba(255,255,255,.16),0 0 11px rgba(255,232,242,.9)}",
      ".dfe-icon-button{border-color:rgba(255,255,255,.29);background:rgba(255,255,255,.16);color:#fffafd;box-shadow:inset 0 1px 0 rgba(255,255,255,.18)}.dfe-icon-button:hover{background:rgba(255,255,255,.28);border-color:rgba(255,255,255,.54);color:#fff}.dfe-icon-button.is-close:hover{background:rgba(255,126,164,.3);border-color:rgba(255,217,229,.52)}",
      ".dfe-tabs{padding:10px 14px 13px;border-bottom:1px solid rgba(222,157,181,.24);background:linear-gradient(180deg,#fff3f7,#fffaf9);box-shadow:inset 0 -1px 0 rgba(255,255,255,.9)}",
      ".dfe-tab{height:37px;border-color:rgba(213,151,175,.17);background:rgba(255,255,255,.72);color:#786374;font-size:12.2px;box-shadow:inset 0 1px 0 rgba(255,255,255,.9),0 2px 7px rgba(142,94,123,.035)}",
      ".dfe-tab:hover{transform:translateY(-1px) rotate(-.3deg);border-color:rgba(226,132,169,.34);background:#fff;color:#9b5576;box-shadow:0 5px 13px rgba(176,105,137,.11)}",
      ".dfe-tab.is-active{border-color:rgba(255,255,255,.9);color:#fff;background:linear-gradient(135deg,#ff9fc1 0%,#e994c1 45%,#a89ae2 100%);box-shadow:0 6px 15px rgba(211,116,157,.24),inset 0 1px 0 rgba(255,255,255,.38);transform:translateY(-1px)}",
      ".dfe-tab-count{background:rgba(255,255,255,.24)}.dfe-tab.is-active .dfe-tab-count{background:rgba(255,255,255,.22);color:#fff}",
      ".dfe-content{padding:16px 15px 24px;background:radial-gradient(circle at 92% 4%,rgba(255,176,204,.17),transparent 27%),radial-gradient(circle at 3% 34%,rgba(138,175,235,.12),transparent 24%),radial-gradient(circle at 96% 76%,rgba(178,157,226,.1),transparent 26%),linear-gradient(180deg,#fffaf8,#fff6fa)}",
      ".dfe-content::-webkit-scrollbar-thumb{background:rgba(225,131,168,.34);background-clip:padding-box;border-width:3px}.dfe-content::-webkit-scrollbar-thumb:hover{background:rgba(215,107,151,.48);background-clip:padding-box}",
      ".dfe-card{padding:17px;border:1px solid rgba(224,158,183,.2);border-radius:22px;background:linear-gradient(145deg,rgba(255,255,255,.97),rgba(255,247,250,.94));box-shadow:0 10px 28px rgba(151,101,128,.09),inset 0 1px 0 rgba(255,255,255,1)}",
      ".dfe-card::after{right:-20px;top:-42px;width:165px;height:125px;background:radial-gradient(ellipse,rgba(255,176,204,.16),transparent 69%)}",
      ".dfe-card-head{gap:9px;margin-bottom:14px}.dfe-card-head::before{width:8px;height:8px;border-radius:50%;background:linear-gradient(145deg,#ff9fc1,#ef83b1);box-shadow:0 0 0 3px rgba(255,159,193,.12),0 2px 5px rgba(208,101,148,.18)}",
      ".dfe-card-head h3{color:var(--dfe-cute-berry);font-size:13.4px;font-weight:800;letter-spacing:.035em}.dfe-card-head>span{font-size:10.8px;color:#a08494}",
      ".dfe-now-card{border-color:rgba(245,150,184,.27);background:radial-gradient(circle at 106% -8%,rgba(255,183,207,.28),transparent 37%),radial-gradient(circle at -7% 110%,rgba(165,181,239,.15),transparent 32%),linear-gradient(145deg,#fffefd,#fff3f8);box-shadow:0 14px 34px rgba(195,116,149,.12),inset 0 1px 0 #fff}",
      ".dfe-now-card::before{content:'♡';right:17px;top:-18px;color:rgba(232,128,169,.1);font:132px/1 Georgia,serif;transform:rotate(8deg)}",
      ".dfe-activity-line{font-size:15.5px;color:#573f54}",
      ".dfe-spirit-top b{color:#5e4057}.dfe-spirit-top em{background:#fff0f5;color:#b15c82}.dfe-soft-track{border-color:rgba(227,159,184,.2);background:#faeaf1}.dfe-soft-track i{background:linear-gradient(90deg,#ffb1cb,#ef8fb3 57%,#a79ce3);box-shadow:0 0 12px rgba(232,129,169,.24),inset 0 1px 0 rgba(255,255,255,.55)}",
      ".dfe-chip{font-weight:600;box-shadow:inset 0 1px 0 rgba(255,255,255,.7),0 1px 4px rgba(160,104,132,.035)}.dfe-chip.is-feeling{background:#fff0f6;border-color:#f6c6d9;color:#a44f76}.dfe-chip.is-extreme{background:#fff0ed;border-color:#f5cdc7;color:#bd625e}.dfe-chip.is-event{background:#f2effd;border-color:#ded6f6;color:#765fa8}.dfe-chip.is-warn{background:#fff7df;border-color:#f0dfac;color:#9b721f}.dfe-chip.is-good,.dfe-chip.is-up{background:#eefaf5;border-color:#ceeade;color:#32806b}.dfe-chip.is-down{background:#fff0f2;border-color:#f1d4da;color:#b55c6b}.dfe-chip.is-muted{background:#f8f3f6;border-color:#ebdfe5;color:#a58b98}",
      ".dfe-axis-grid{gap:10px}.dfe-axis-card{border-radius:17px;border-color:rgba(224,157,181,.19);box-shadow:inset 0 1px 0 rgba(255,255,255,.94),0 4px 13px rgba(152,99,126,.045)}",
      ".dfe-axis-card:nth-child(1){background:linear-gradient(145deg,#fff1f6,#fffafd)}.dfe-axis-card:nth-child(2){background:linear-gradient(145deg,#edf5ff,#fafdff)}.dfe-axis-card:nth-child(3){background:linear-gradient(145deg,#fff1f0,#fffaf9)}.dfe-axis-card:nth-child(4){background:linear-gradient(145deg,#f4efff,#fdfaff)}.dfe-axis-card:nth-child(5){background:linear-gradient(145deg,#fff5e9,#fffbf6)}.dfe-axis-card:nth-child(6){background:linear-gradient(145deg,#ecfaf6,#f9fffd)}",
      ".dfe-axis-top span{color:#907989}.dfe-axis-top strong{color:#5b4055}.dfe-axis-label{color:#573e52}.dfe-axis-track{border-color:rgba(226,164,187,.2);background:#f9eaf0}.dfe-axis-center{background:rgba(152,112,131,.28)}.dfe-axis-dot{border-color:#e58eb0;background:#fff;box-shadow:0 1px 6px rgba(194,105,143,.28)}.dfe-axis-note{color:#9a8190}",
      ".dfe-flow-index{border-color:rgba(233,164,190,.22);border-radius:50%;background:linear-gradient(145deg,#fff3f7,#f1f3ff);color:#b06a89;box-shadow:0 2px 6px rgba(165,105,134,.06)}.dfe-flow-body h4{color:#5c4055}.dfe-flow-step{border-bottom-color:rgba(226,168,188,.2)}",
      ".dfe-quote{border-left-color:#efb0c7;border-radius:0 13px 13px 0;background:#fffafc}.dfe-quote.is-warm{border-left-color:#eca4bc;background:linear-gradient(90deg,#fff2f7,#fffafd)}.dfe-quote.is-neutral{border-left-color:#bdcce9;background:#f8fbff}.dfe-quote-label{color:#a48392}",
      ".dfe-round details{border-color:rgba(225,165,187,.2);background:#fffdfd;box-shadow:0 5px 17px rgba(151,100,126,.055)}.dfe-message.is-user .dfe-bubble{border-color:#d9e6fa;border-top-left-radius:5px;background:linear-gradient(135deg,#f1f7ff,#fbfdff);color:#526476}.dfe-message.is-her .dfe-bubble{border-color:#f3cbdc;border-top-right-radius:5px;background:linear-gradient(135deg,#fff0f6,#fff9fc);color:#694b60}.dfe-badge.is-ok{background:#eefaf5;color:#317e69}.dfe-badge.is-bad{background:#fff0f2;color:#b55c6b}.dfe-badge.is-warn{background:#fff7df;color:#9b721f}.dfe-badge.is-muted{background:#f4eef3;color:#957987}",
      ".dfe-inner-details{border-color:rgba(226,169,190,.2);background:#fffafc}.dfe-list-item{border-color:rgba(228,178,197,.17);background:linear-gradient(145deg,#fffafc,#fffefe);box-shadow:inset 0 1px 0 #fff}",
      ".dfe-segment{border-color:rgba(225,163,187,.22);background:#fbf0f5}.dfe-segment button.is-active{color:#9d5377;background:#fff;box-shadow:0 2px 7px rgba(173,108,140,.11)}.dfe-axis-picker button{border-color:rgba(223,159,183,.2);background:#fffafc;color:#8a6d7d}.dfe-axis-picker button.is-active{border-color:#efabc3;background:linear-gradient(135deg,#fff0f5,#f4f0ff);color:#a14f77}",
      ".dfe-chart-card{border-color:rgba(223,159,183,.2);background:linear-gradient(160deg,#fff6fa,#f9fbff);box-shadow:inset 0 1px 0 #fff,0 4px 12px rgba(153,102,129,.045)}.dfe-chart-grid{stroke:#eadde6}.dfe-chart-dot{stroke:#e78fae;fill:#fff;filter:drop-shadow(0 1px 4px rgba(207,121,158,.25))}",
      ".dfe-kv{background:linear-gradient(145deg,#fff8fb,#fbfbff);border:1px solid rgba(228,172,192,.16)}.dfe-health{background:linear-gradient(145deg,#fff7fa,#f9fbff);border:1px solid rgba(228,172,192,.15)}.dfe-warning{background:#fff7e1;border-color:#f0dfac;color:#956a1a}.dfe-offline{background:#fff5e9;border-color:#f0dfc0;color:#946c35}.dfe-offline button{background:#fffaf3;border-color:#ebd2aa;color:#946c35}",
      ".dfe-drawer-foot{padding:10px 16px;border-top:1px solid rgba(237,170,194,.26);background:linear-gradient(90deg,#fff0f6,#f8f5ff);color:#aa8999;font-size:9.6px}.dfe-loading span{filter:drop-shadow(0 8px 14px rgba(220,130,166,.18))}",
      ".dfe-header-button{border-color:rgba(218,145,176,.22);background:linear-gradient(135deg,#fff5f9,#eef3ff);color:#865b74}.dfe-header-button:hover,.dfe-header-button.is-active{border-color:rgba(226,132,169,.4);background:linear-gradient(135deg,#ffeaf3,#edf2ff);color:#a34f77}",
      "@media (prefers-color-scheme:dark){.dfe-overlay{--dfe-accent:#ff9fc1;--dfe-accent-soft:#3c2937;--dfe-aqua-strong:#ff9fc1;--dfe-glass-edge:rgba(255,155,190,.15);--dfe-card-lift:0 12px 32px rgba(0,0,0,.21),inset 0 1px 0 rgba(255,255,255,.04);--dfe-deep-shadow:-24px 0 80px rgba(0,0,0,.52)}.dfe-drawer-head{background:radial-gradient(circle at 14% -28%,rgba(255,255,255,.13),transparent 37%),radial-gradient(circle at 92% 16%,rgba(255,160,195,.15),transparent 34%),linear-gradient(122deg,#28264d,#4c457a 52%,#835b78)}.dfe-tabs{background:linear-gradient(180deg,#2c263d,#33283f);border-bottom-color:rgba(255,155,190,.15)}.dfe-tab{border-color:rgba(255,183,210,.11);background:rgba(255,255,255,.04);color:#d4bac8}.dfe-tab:hover{background:rgba(255,171,202,.09);color:#ffeaf3}.dfe-tab.is-active{background:linear-gradient(135deg,#d978a2,#9b87d3);color:#fff}.dfe-content{background:radial-gradient(circle at 92% 4%,rgba(255,137,180,.1),transparent 27%),radial-gradient(circle at 3% 34%,rgba(122,154,225,.08),transparent 24%),linear-gradient(180deg,#221e2b,#271e2a)}.dfe-card{background:linear-gradient(145deg,rgba(45,38,51,.97),rgba(38,32,46,.94));border-color:rgba(255,153,189,.14)}.dfe-now-card{background:radial-gradient(circle at 106% -8%,rgba(255,144,184,.14),transparent 37%),linear-gradient(145deg,#35283a,#2d2638)}.dfe-axis-card:nth-child(1){background:linear-gradient(145deg,#3b2935,#322832)}.dfe-axis-card:nth-child(2){background:linear-gradient(145deg,#263446,#29313f)}.dfe-axis-card:nth-child(3){background:linear-gradient(145deg,#3b2b31,#34272e)}.dfe-axis-card:nth-child(4){background:linear-gradient(145deg,#342b43,#2c293b)}.dfe-axis-card:nth-child(5){background:linear-gradient(145deg,#3b3228,#312b2b)}.dfe-axis-card:nth-child(6){background:linear-gradient(145deg,#263b38,#28322f)}.dfe-axis-track,.dfe-soft-track{background:#3a2c36;border-color:rgba(255,156,192,.13)}.dfe-axis-dot{background:#332a36;border-color:#ed93b5}.dfe-quote,.dfe-inner-details,.dfe-round details,.dfe-list-item{background:#302735;border-color:rgba(255,157,192,.12)}.dfe-quote.is-neutral{background:#273139}.dfe-message.is-user .dfe-bubble{background:#25303e;border-color:#34475c;color:#dbe7f5}.dfe-message.is-her .dfe-bubble{background:#3b2936;border-color:#55394a;color:#ffeaf3}.dfe-chart-card{background:linear-gradient(160deg,#322936,#29303e);border-color:rgba(255,157,192,.13)}.dfe-chart-grid{stroke:#4a3b47}.dfe-drawer-foot{background:linear-gradient(90deg,#2c2432,#30283f);color:#c7a8b7}.dfe-chip.is-feeling{background:#432d3a;border-color:#5c3d4d;color:#ffc0d7}.dfe-chip.is-event{background:#342f49;border-color:#49425f;color:#d7c6f4}.dfe-chip.is-extreme{background:#432d2c;border-color:#5c3c39;color:#ffc2ba}.dfe-chip.is-good,.dfe-chip.is-up{background:#293d38;border-color:#39564f;color:#a7e4d4}.dfe-chip.is-warn{background:#413421;border-color:#5a482d;color:#f0cf8c}.dfe-chip.is-down{background:#432a30;border-color:#5b3941;color:#f3b4c0}.dfe-chip.is-muted{background:#362f37;border-color:#494049;color:#c0a8b4}}",
      "@media (prefers-color-scheme:dark){.dfe-budget-notice{background:#3d3020;border-bottom-color:#5a482d;color:#f0cf8c}}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-overlay{--dfe-accent:#ff9fc1;--dfe-accent-soft:#3c2937;--dfe-aqua-strong:#ff9fc1;--dfe-glass-edge:rgba(255,155,190,.15);--dfe-card-lift:0 12px 32px rgba(0,0,0,.21),inset 0 1px 0 rgba(255,255,255,.04);--dfe-deep-shadow:-24px 0 80px rgba(0,0,0,.52)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-drawer-head{background:radial-gradient(circle at 14% -28%,rgba(255,255,255,.13),transparent 37%),radial-gradient(circle at 92% 16%,rgba(255,160,195,.15),transparent 34%),linear-gradient(122deg,#28264d,#4c457a 52%,#835b78)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-tabs{background:linear-gradient(180deg,#2c263d,#33283f);border-bottom-color:rgba(255,155,190,.15)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-budget-notice{background:#3d3020;border-bottom-color:#5a482d;color:#f0cf8c}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-tab{border-color:rgba(255,183,210,.11);background:rgba(255,255,255,.04);color:#d4bac8}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-tab.is-active{background:linear-gradient(135deg,#d978a2,#9b87d3);color:#fff}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-content{background:radial-gradient(circle at 92% 4%,rgba(255,137,180,.1),transparent 27%),radial-gradient(circle at 3% 34%,rgba(122,154,225,.08),transparent 24%),linear-gradient(180deg,#221e2b,#271e2a)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-card{background:linear-gradient(145deg,rgba(45,38,51,.97),rgba(38,32,46,.94));border-color:rgba(255,153,189,.14)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-now-card{background:radial-gradient(circle at 106% -8%,rgba(255,144,184,.14),transparent 37%),linear-gradient(145deg,#35283a,#2d2638)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-axis-card{background:linear-gradient(145deg,#352b3b,#2c2938)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-chart-card{background:linear-gradient(160deg,#322936,#29303e);border-color:rgba(255,157,192,.13)}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-drawer-foot{background:linear-gradient(90deg,#2c2432,#30283f);color:#c7a8b7}",
      "@media (prefers-color-scheme:dark){.dfe-card-head h3,.dfe-axis-top strong,.dfe-axis-label,.dfe-activity-line,.dfe-spirit-top b,.dfe-flow-body h4{color:#f5dce8}.dfe-card-head>span,.dfe-axis-top span,.dfe-axis-note,.dfe-quote-label{color:#c7a9b8}.dfe-empty{color:#bba0ad}}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-card-head h3,:is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-axis-top strong,:is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-axis-label,:is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-activity-line,:is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-spirit-top b,:is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-flow-body h4{color:#f5dce8}",
      ":is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-card-head>span,:is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-axis-top span,:is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-axis-note,:is(html[data-theme='dark'],body[data-theme='dark'],html.dark,body[data-ds-dark-theme]) .dfe-quote-label{color:#c7a9b8}",
      ".dfe-drawer{width:min(360px,calc(100vw - 24px));height:min(548px,calc(100vh - 24px));margin:12px 12px 12px 0;align-self:flex-start;border:1px solid rgba(255,193,215,.42);border-radius:26px;transition:width .2s ease,height .2s ease,border-radius .2s ease}",
      ".dfe-overlay.is-expanded .dfe-drawer{width:min(820px,calc(100vw - 72px));height:calc(100vh - 24px);margin:12px 12px 12px 0;border-radius:24px}",
      ".dfe-brand h2{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}",
      "@media (max-width:760px){.dfe-drawer,.dfe-overlay.is-expanded .dfe-drawer{width:calc(100vw - 18px);height:calc(100vh - 18px);margin:9px;border-radius:18px}}",
    ].join("\n");

    var inject = ["slots"];

    function apply(ctx) {
      var style = document.createElement("style");
      style.setAttribute("data-dsh-fishpet-emotion", "1");
      style.textContent = CSS;
      document.head.append(style);
      if (typeof ctx.effect === "function") {
        ctx.effect(function () {
          return function () { style.remove(); };
        });
      }
      ctx.slots.inject("conversation.session.header.utilities", function () {
        return ctx.slots.register({
          name: "conversation.session.header.utilities",
          id: "dsh-fishpet-emotion:header",
          order: 25,
        }, HeaderButton);
      });
      ctx.slots.inject("shell.overlay", function () {
        return ctx.slots.register({
          name: "shell.overlay",
          id: "dsh-fishpet-emotion:drawer",
          order: 75,
        }, Drawer);
      });
    }

    var captured = {};
    var activeSlot = "";
    apply({
      effect: function () {},
      slots: {
        inject: function (slot, register) {
          activeSlot = slot;
          register();
          activeSlot = "";
        },
        register: function (meta) {
          if (activeSlot === "conversation.session.header.utilities") {
            captured.header = HeaderButton;
          } else if (activeSlot === "shell.overlay") {
            captured.drawer = Drawer;
          }
          return { meta: meta };
        },
      },
    });

    var shimStyle = document.createElement("style");
    shimStyle.textContent =
      ".dfe-hidden-header{display:none!important}" +
      "#emotionDashboardRoot .dfe-overlay{font-family:'Microsoft YaHei UI','Segoe UI',sans-serif}";
    document.head.append(shimStyle);

    var root = null;
    window.FishPetEmotionDashboard = {
      mount: function (container) {
        if (!container || !captured.drawer) return false;
        root = window.ReactDOM.createRoot(container);
        root.render(h(React.Fragment, null,
          h("div", { className: "dfe-hidden-header", "aria-hidden": "true" },
            captured.header ? h(captured.header) : null,
          ),
          h(captured.drawer),
        ));
        return true;
      },
      open: function () {
        var button = document.querySelector(".dfe-hidden-header .dfe-header-button");
        if (button) button.click();
      },
      close: function () {
        var button = document.querySelector(".dfe-overlay .dfe-icon-button.is-close");
        if (button) button.click();
      },
      isOpen: function () {
        return Boolean(document.querySelector("#emotionDashboardRoot .dfe-overlay"));
      },
    };
})();
