export function shuffle(items, random = Math.random) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function answerLabel(value) {
  return value.split(/[,;/]/)[0].trim();
}

export function matchingCardLabels(first, second) {
  return first.en === second.en ||
    normalizeAnswer(answerLabel(first.ru)) === normalizeAnswer(answerLabel(second.ru));
}

// Avoid ambiguous cards: only one instance of a displayed translation or word.
export function takeNext(queue, active, conflicts = matchingCardLabels) {
  const index = queue.findIndex(word => !active.some(other =>
    other && conflicts(word, other)));
  return index === -1 ? null : queue.splice(index, 1)[0];
}

export function normalizeAnswer(value) {
  return value.normalize('NFC').toLowerCase().replace(/ё/g, 'е')
    .replace(/[’‘ʼ]/g, "'").replace(/[‐‑–]/g, '-')
    .replace(/[.,!?…]/g, ' ').trim().replace(/\s+/g, ' ');
}

export function answerVariants(value) {
  return [...new Set([value, ...value.split(/[,;/]/)].map(normalizeAnswer).filter(Boolean))];
}

// Linear, bounded comparison: a single edit or adjacent transposition.
function oneTypo(a, b) {
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

export function checkAnswer(input, expected, allowTypo = false) {
  const value = normalizeAnswer(input);
  const variants = answerVariants(expected);
  if (!value) return { correct: false, typo: false };
  if (variants.includes(value)) return { correct: true, typo: false };
  const typo = allowTypo && variants.some(answer => oneTypo(value, answer));
  return { correct: typo, typo };
}

export function makeChoices(word, pool, direction, random = Math.random) {
  const from = direction === 'en-ru' ? 'en' : 'ru';
  const to = from === 'en' ? 'ru' : 'en';
  const equivalent = pool.filter(other => answerVariants(other[from]).some(value => answerVariants(word[from]).includes(value)));
  const excluded = new Set([word, ...equivalent].flatMap(other => answerVariants(other[to])));
  const candidates = shuffle(pool, random);
  const result = [word[to]];
  for (const candidate of candidates) {
    const variants = answerVariants(candidate[to]);
    if (variants.some(value => excluded.has(value))) continue;
    result.push(candidate[to]);
    variants.forEach(value => excluded.add(value));
    if (result.length === 5) break;
  }
  return shuffle(result, random);
}

const homophones = new Map();
for (const group of `
  to too two | for four fore | one won | eight ate | no know | new knew | hear here
  there their they're | where wear ware | right write rite wright | see sea | meet meat
  buy by bye | son sun | week weak | blue blew | read red reed | lead led | night knight
  flower flour | hour our | pair pear pare | peace piece | plain plane | break brake
  mail male | tail tale | whole hole | bare bear | fair fare | dear deer | road rode rowed
  sale sail | cell sell | wait weight | way weigh | rain reign rein | which witch
  whether weather | be bee | your you're | its it's | eye i | hi high | would wood
  through threw | made maid | allowed aloud | past passed | waste waist | some sum
  board bored | die dye | heal heel | steal steel | sweet suite | missed mist | great grate
  so sew sow | sent cent scent | sore soar | soul sole | stairs stares | site sight cite
  role roll | who's whose | ball bawl | pain pane | none nun
  not knot | feet feat | oh owe | nose knows | beat beet | tea tee | p pea
  rose rows | higher hire | hare hair | real reel | principal principle | close clothes
`.trim().split(/\s*\|\s*|\n\s*/)) {
  for (const word of group.split(' ')) homophones.set(word, group);
}

export function needsMeaning(text) {
  return homophones.has(normalizeAnswer(text));
}

export function listeningChoices(word, pool) {
  const group = homophones.get(normalizeAnswer(word.en));
  const candidates = group ? pool.map(other =>
    homophones.get(normalizeAnswer(other.en)) === group ? { ...other, en: word.en } : other
  ) : pool;
  return makeChoices(word, candidates, 'en-ru');
}
