// Reads an answer of the chat against what the site's policy says it must hold: each text of `includes`, and a result
// of the tool named in `tool`. It compares text and asks no second model, so the same answer always reads the same.

// One number with a separator between its thousands, or with decimals alone.
const GROUPED = /^([1-9]\d{0,2}([,.' ])\d{3}(?:\2\d{3})*)(?:(?!\2)[.,](\d+))?$/;
const DECIMAL = /^(\d+)()[.,](\d+)$/;

// 1,249.50 and 1.249,50 both read 1249.5, and 249.00 reads 249. The commas of 38,39,40 separate three numbers.
function plainNumber(written) {
  const [, whole, , decimals = '0'] = GROUPED.exec(written) ?? DECIMAL.exec(written) ?? [];
  return whole ? String(Number(`${whole.replace(/\D/g, '')}.${decimals}`)) : written.replaceAll(',', ' ');
}

// Case, the kind of space or apostrophe, the emphasis of Markdown and the marks of writing direction do not count.
function plain(text) {
  return text.normalize('NFKC')
    .replace(/[\u061c\u200e\u200f\u2066-\u2069*_`]/g, '')
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) % 16))
    .replace(/\u066b/g, '.')
    .replace(/\u066c/g, ',')
    .replace(/\u2019/g, '\'')
    .replace(/\s+/g, ' ')
    .replace(/\d+(?:[.,']\d+| \d{3}(?!\d))*/g, plainNumber)
    .trim()
    .toLowerCase();
}

// A number counts only whole, and so does a word of a script that puts spaces between words: 249 is not in 1249 or
// 249.99, and "no" is not in "cannot". Chinese, Japanese and Thai have no such spaces, and Arabic and Hebrew join
// "the" and "and" to the word.
const LETTER = '[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}]';

export function holds(answer, text) {
  const wanted = plain(text);
  const literal = wanted.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  // Each end of the text looks at its own first or last character and at the one beside it in the answer.
  const start = `(?<!\\d\\.?(?=\\d)|${LETTER}(?=${LETTER}))`;
  const end = `(?!(?<=\\d)\\.?\\d|(?<=${LETTER})${LETTER})`;
  return new RegExp(start + literal + end, 'u').test(plain(answer));
}

const isText = (value) => typeof value === 'string' && plain(value) !== '';

// Why an entry can check nothing, or null.
function problemOf(entry) {
  const { question, includes = [], tool, ...others } = entry ?? {};
  const [unknown] = Object.keys(others);
  if (unknown) {
    return `the entry has an unknown field "${unknown}"`;
  }
  const checks = Array.isArray(includes) ? [...includes, ...(tool === undefined ? [] : [tool])] : [];
  return isText(question) && checks.length && checks.every(isText)
    ? null
    : 'an entry has a question, with a list of texts in includes, the name of a tool in tool, or both';
}

// The policy's `expectedAnswers`, each as { entry, name, problem }. An entry with a problem fails its line, since a
// skipped one would read as an answer checked.
export function readExpectedAnswers({ expectedAnswers = [] }) {
  return [expectedAnswers].flat()
    .map((entry) => ({ entry, name: entry?.question ?? 'an entry with no question', problem: problemOf(entry) }));
}

// What the answer lacks, one text for each. `calls` lists the tools that ran as { name, failed }.
export function lacks({ includes = [], tool }, { text, calls }) {
  const missing = includes.filter((wanted) => !holds(text, wanted)).map((wanted) => `the answer does not hold "${wanted}"`);
  const runs = calls.filter((call) => call.name === tool);
  if (tool && !runs.some((call) => !call.failed)) {
    missing.push(runs.length ? `${tool} returned an error` : `${tool} was not called`);
  }
  return missing;
}
