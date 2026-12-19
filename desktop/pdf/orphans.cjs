// 지운 쪽을 가리키는 것(양식 칸·책갈피·링크·이름 목적지)을 걷어 낸다.
//
// 쪽을 지우거나 골라 내보내면 pruneUnreachable이 지운 쪽의 내용은 버리지만, 양식 칸(/AcroForm /Fields)·책갈피(/Outlines)처럼
// 문서 맨 위에서 닿는 것은 그대로 남아 지운 쪽에 적었던 값(주민번호 같은)·제목이 파일에 남는다.
// 그래서 원래 쪽(originals) 가운데 저장본에 없는 쪽을 가리키는 것만 빼고, 나머지는 건드리지 않는다.
const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFString, PDFHexString } = require("pdf-lib");

const N = (name) => PDFName.of(name);

/** 쪽 사전·객체 → 사전 (참조면 따라간다) */
const look = (context, value) => (value instanceof PDFRef ? context.lookup(value) : value);

const annotTags = (page) => {
  const out = new Set();
  const annots = page.node.Annots();
  if (!annots) return out;
  for (let i = 0; i < annots.size(); i += 1) {
    const ref = annots.get(i);
    if (ref instanceof PDFRef) out.add(ref.tag);
  }
  return out;
};

/** 처음 연 문서의 쪽을 지우기 전에 불러, 쪽·칸 조각 참조를 적어 둔다 */
const snapshotPages = (pages) => {
  const pageTags = new Set();
  const annots = new Set();
  for (const page of pages) {
    pageTags.add(page.ref.tag);
    for (const tag of annotTags(page)) annots.add(tag);
  }
  return { pageTags, annots };
};

const textOf = (value) => {
  if (value instanceof PDFName) return value.decodeText();
  if (value instanceof PDFString || value instanceof PDFHexString) return value.decodeText();
  return null;
};

/** 이름 목적지 표: 이름 → 목적지 값 (/Dests 사전과 /Names /Dests 이름 트리) */
const namedDestinations = (doc) => {
  const { context, catalog } = doc;
  const map = new Map();
  const dests = look(context, catalog.get(N("Dests")));
  if (dests instanceof PDFDict) for (const [key, value] of dests.entries()) map.set(key.decodeText(), value);
  const names = look(context, catalog.get(N("Names")));
  const root = names instanceof PDFDict ? look(context, names.get(N("Dests"))) : null;
  const walk = (node, depth) => {
    if (!(node instanceof PDFDict) || depth > 40) return;
    const pairs = look(context, node.get(N("Names")));
    if (pairs instanceof PDFArray) {
      for (let i = 0; i + 1 < pairs.size(); i += 2) {
        const key = textOf(look(context, pairs.get(i)));
        if (key != null) map.set(key, pairs.get(i + 1));
      }
    }
    const kids = look(context, node.get(N("Kids")));
    if (kids instanceof PDFArray) for (const kid of kids.asArray()) walk(look(context, kid), depth + 1);
  };
  walk(root, 0);
  return { map, dests, root };
};

/**
 * 지운 쪽을 가리키는 것을 걷어 낸다.
 * @param {PDFDocument} doc  쪽 정리가 끝난 문서 (doc.getPages()가 저장할 쪽)
 * @param {{ pageTags: Set<string>, annots: Set<string> }} before  처음 연 문서의 쪽·칸 조각 (snapshotPages)
 */
const dropOrphans = (doc, before) => {
  const { context, catalog } = doc;
  const kept = doc.getPages();
  const keptPageTags = new Set(kept.map((page) => page.ref.tag));
  const deadPages = new Set([...before.pageTags].filter((tag) => !keptPageTags.has(tag)));
  if (!deadPages.size) return;
  const keptAnnots = new Set();
  for (const page of kept) for (const tag of annotTags(page)) keptAnnots.add(tag);
  const deadAnnots = new Set([...before.annots].filter((tag) => !keptAnnots.has(tag)));

  const named = namedDestinations(doc);
  const deadNames = new Set();

  // 목적지가 가리키는 쪽의 참조 태그 (없으면 null)
  const destTag = (value, depth = 0) => {
    if (depth > 4) return null;
    const target = look(context, value);
    if (target instanceof PDFArray) {
      const first = target.get(0);
      return first instanceof PDFRef ? first.tag : null;
    }
    if (target instanceof PDFDict) return destTag(target.get(N("D")), depth + 1);
    const name = textOf(target);
    if (name != null && named.map.has(name)) return destTag(named.map.get(name), depth + 1);
    return null;
  };
  const isDead = (value) => {
    const tag = destTag(value);
    return tag != null && deadPages.has(tag);
  };
  for (const [name, value] of named.map) if (isDead(value)) deadNames.add(name);
  /** 사전(책갈피·링크)의 /Dest나 /A(GoTo)가 지운 쪽을 가리키는가 */
  const pointsAtDeadPage = (dict) => {
    if (dict.get(N("Dest")) && isDead(dict.get(N("Dest")))) return true;
    const action = look(context, dict.get(N("A")));
    if (action instanceof PDFDict && action.get(N("S"))?.decodeText?.() === "GoTo" && isDead(action.get(N("D")))) return true;
    return false;
  };
  const hasTarget = (dict) => !!dict.get(N("Dest")) || look(context, dict.get(N("A"))) instanceof PDFDict;

  // 1. 양식 칸: 조각(widget)이 모두 지운 쪽에 있던 칸은 값째 뺀다
  const acroForm = look(context, catalog.get(N("AcroForm")));
  if (acroForm instanceof PDFDict && deadAnnots.size) {
    const removed = new Set();
    const keepField = (ref, depth) => {
      if (depth > 40) return true;
      const dict = look(context, ref);
      if (!(dict instanceof PDFDict)) return true;
      const tag = ref instanceof PDFRef ? ref.tag : null;
      const kids = look(context, dict.get(N("Kids")));
      if (kids instanceof PDFArray && kids.size()) {
        const list = kids.asArray();
        const alive = list.filter((kid) => keepField(kid, depth + 1));
        if (!alive.length) {
          if (tag) removed.add(tag);
          return false;
        }
        if (alive.length !== list.length) {
          // 하나 고르기 칸의 /Opt는 조각 순서와 짝이다: 조각을 뺐으면 같은 자리의 /Opt 글도 빼고,
          // 남은 조각의 켜짐 상태 이름('0','1' 같은 /Opt 번호)·/AS·/V도 새 순서로 다시 매겨 다른 프로그램도 같은 값으로 읽게 한다
          const opt = look(context, dict.get(N("Opt")));
          if (opt instanceof PDFArray && opt.size() === list.length) {
            const items = opt.asArray();
            dict.set(N("Opt"), context.obj(items.filter((_item, index) => alive.includes(list[index]))));
            const renumber = new Map(); // 옛 번호 → 새 번호
            list.forEach((kid, index) => {
              const at = alive.indexOf(kid);
              if (at >= 0) renumber.set(String(index), String(at));
            });
            const rename = (name) => (renumber.has(name) ? renumber.get(name) : name);
            for (const kid of alive) {
              const widget = look(context, kid);
              if (!(widget instanceof PDFDict)) continue;
              const appearance = look(context, widget.get(N("AP")));
              if (appearance instanceof PDFDict) {
                for (const key of ["N", "D"]) {
                  const states = look(context, appearance.get(N(key)));
                  if (!(states instanceof PDFDict)) continue;
                  const entries = states.keys().map((name) => [name, states.get(name)]);
                  const moved = entries.map(([name, value]) => [name.decodeText(), value]).filter(([name]) => renumber.has(name));
                  for (const [name] of moved) states.delete(N(name));
                  for (const [name, value] of moved) states.set(N(rename(name)), value);
                }
              }
              const state = widget.get(N("AS"));
              if (state instanceof PDFName && /^\d+$/.test(state.decodeText())) widget.set(N("AS"), renumber.has(state.decodeText()) ? N(rename(state.decodeText())) : N("Off"));
            }
            for (const key of ["V", "DV"]) {
              const value = dict.get(N(key));
              if (!(value instanceof PDFName)) continue;
              const name = value.decodeText();
              // 지운 조각을 고른 상태였으면 고른 것 없음으로 둔다 (엉뚱한 남은 조각이 켜지지 않게)
              if (/^\d+$/.test(name) && !renumber.has(name)) dict.set(N(key), N("Off"));
              else dict.set(N(key), N(rename(name)));
            }
          }
          dict.set(N("Kids"), context.obj(alive));
        }
        return true;
      }
      if (tag && deadAnnots.has(tag)) {
        removed.add(tag);
        return false;
      }
      return true;
    };
    const fields = look(context, acroForm.get(N("Fields")));
    if (fields instanceof PDFArray) {
      const list = fields.asArray();
      const alive = list.filter((ref) => keepField(ref, 0));
      if (alive.length !== list.length) {
        if (!alive.length) catalog.delete(N("AcroForm"));
        else {
          acroForm.set(N("Fields"), context.obj(alive));
          const order = look(context, acroForm.get(N("CO")));
          if (order instanceof PDFArray) acroForm.set(N("CO"), context.obj(order.asArray().filter((ref) => !(ref instanceof PDFRef && removed.has(ref.tag)))));
        }
      }
    }
  }

  // 2. 책갈피: 지운 쪽을 가리키는 항목을 빼고, 그 아래 항목은 한 단계 올린다. 열림·닫힘과 /Count는 다시 맞춘다
  const outlines = look(context, catalog.get(N("Outlines")));
  if (outlines instanceof PDFDict && outlines.get(N("First"))) {
    let dirty = false;
    const children = (parent) => {
      const out = [];
      let ref = parent.get(N("First"));
      const guard = new Set();
      while (ref instanceof PDFRef && !guard.has(ref.tag)) {
        guard.add(ref.tag);
        const item = look(context, ref);
        if (!(item instanceof PDFDict)) break;
        out.push({ ref, item });
        ref = item.get(N("Next"));
      }
      return out;
    };
    // 남길 항목을 트리로 모은다 (항목이 빠지면 그 자식이 그 자리에 오른다)
    const collect = (parent, depth) => {
      const result = [];
      for (const { ref, item } of children(parent)) {
        const sub = depth > 60 ? [] : collect(item, depth + 1);
        if (hasTarget(item) && pointsAtDeadPage(item)) {
          dirty = true;
          result.push(...sub);
        } else {
          result.push({ ref, item, kids: sub, open: (item.get(N("Count")) instanceof PDFNumber ? item.get(N("Count")).asNumber() : 0) > 0 });
        }
      }
      return result;
    };
    const tree = collect(outlines, 0);
    if (dirty) {
      const link = (parent, parentRef, nodes) => {
        let shown = 0;
        nodes.forEach((node, i) => {
          node.item.set(N("Parent"), parentRef);
          if (i > 0) node.item.set(N("Prev"), nodes[i - 1].ref);
          else node.item.delete(N("Prev"));
          if (i < nodes.length - 1) node.item.set(N("Next"), nodes[i + 1].ref);
          else node.item.delete(N("Next"));
          const inner = link(node.item, node.ref, node.kids);
          if (node.kids.length) node.item.set(N("Count"), context.obj(node.open ? inner : -inner));
          else node.item.delete(N("Count"));
          shown += 1 + (node.open ? inner : 0);
        });
        if (nodes.length) {
          parent.set(N("First"), nodes[0].ref);
          parent.set(N("Last"), nodes[nodes.length - 1].ref);
        } else {
          parent.delete(N("First"));
          parent.delete(N("Last"));
        }
        return shown;
      };
      const rootRef = catalog.get(N("Outlines"));
      const shown = link(outlines, rootRef, tree);
      if (!tree.length) catalog.delete(N("Outlines"));
      else outlines.set(N("Count"), context.obj(shown));
    }
  }

  // 3. 링크: 지운 쪽으로 가던 링크는 목적지를 뺀다 (링크 칸 자체는 남는다)
  for (const page of kept) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i += 1) {
      const annot = look(context, annots.get(i));
      if (!(annot instanceof PDFDict)) continue;
      if (annot.get(N("Dest")) && isDead(annot.get(N("Dest")))) annot.delete(N("Dest"));
      const action = look(context, annot.get(N("A")));
      if (action instanceof PDFDict && action.get(N("S"))?.decodeText?.() === "GoTo" && isDead(action.get(N("D")))) annot.delete(N("A"));
    }
  }
  const open = look(context, catalog.get(N("OpenAction")));
  if (open && (isDead(open) || (open instanceof PDFDict && pointsAtDeadPage(open)))) catalog.delete(N("OpenAction"));

  // 4. 이름 목적지: 지운 쪽을 가리키는 이름을 뺀다
  if (deadNames.size) {
    if (named.dests instanceof PDFDict) for (const name of deadNames) named.dests.delete(N(name));
    const clean = (node, depth) => {
      if (!(node instanceof PDFDict) || depth > 40) return;
      const pairs = look(context, node.get(N("Names")));
      if (pairs instanceof PDFArray) {
        const keep = [];
        for (let i = 0; i + 1 < pairs.size(); i += 2) {
          const key = textOf(look(context, pairs.get(i)));
          if (key == null || !deadNames.has(key)) keep.push(pairs.get(i), pairs.get(i + 1));
        }
        if (keep.length !== pairs.size()) node.set(N("Names"), context.obj(keep));
      }
      const kids = look(context, node.get(N("Kids")));
      if (kids instanceof PDFArray) for (const kid of kids.asArray()) clean(look(context, kid), depth + 1);
    };
    clean(named.root, 0);
  }
};

/**
 * 저장할 쪽 안에 없는 쪽을 가리키는 링크의 목적지를 뺀다 (링크 칸은 남는다).
 * 쪽을 복제하면 링크의 목적지 쪽이 쪽 트리 밖의 복사본으로 따라와 어디도 가리키지 않는 링크가 되고, 그 복사본이 파일에 남는다.
 */
const dropStrayLinks = (doc) => {
  const { context } = doc;
  const kept = doc.getPages();
  const keptTags = new Set(kept.map((page) => page.ref.tag));
  const stray = (value) => {
    const target = look(context, value);
    const first = target instanceof PDFArray ? target.get(0) : null;
    return first instanceof PDFRef && !keptTags.has(first.tag);
  };
  for (const page of kept) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i += 1) {
      const annot = look(context, annots.get(i));
      if (!(annot instanceof PDFDict) || annot.get(N("Subtype"))?.decodeText?.() !== "Link") continue;
      if (annot.get(N("Dest")) && stray(annot.get(N("Dest")))) annot.delete(N("Dest"));
      const action = look(context, annot.get(N("A")));
      if (action instanceof PDFDict && action.get(N("S"))?.decodeText?.() === "GoTo" && stray(action.get(N("D")))) annot.delete(N("A"));
    }
  }
};

module.exports = { dropOrphans, dropStrayLinks, snapshotPages };
