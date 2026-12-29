// Deterministic benchmark fixtures shared by every row.
//
// SMALL and MEDIUM are byte-for-byte the fixtures of the Ruby matrix
// (leptris-ruby/benchmark/leptris_vs_nokogiri.rb) and the Python
// matrix (leptris-py/benchmarks/matrix.py), so the three binding
// matrices stay comparable.
//
// ATTR_HEAVY stresses attribute scanning (many attributes per
// element); TEXT_HEAVY stresses character-data copying (large text
// nodes). Both are compact XML (no inter-element whitespace) so every
// parser builds the same node tree without whitespace-mode differences.

export const SMALL =
  "<catalog>" +
  Array.from({ length: 10 }, (_, i) =>
    `<book id='${i + 1}'><title>Book ${i + 1}</title></book>`).join("") +
  "</catalog>";

export const MEDIUM =
  "<catalog version='2.0'>" +
  Array.from({ length: 100 }, (_, i) => {
    const n = i + 1;
    return `<book id='${n}' lang='en'>` +
      `<title>Book ${n}</title>` +
      `<author id='a${n}'>Author ${n}</author>` +
      `<price currency='USD'>${n}.99</price>` +
      `</book>`;
  }).join("") +
  "</catalog>";

export const ATTR_HEAVY =
  "<records>" +
  Array.from({ length: 500 }, (_, i) => {
    const n = i + 1;
    return `<record id='r${n}' kind='k${n % 5}' status='active' ` +
      `priority='${n % 9}' owner='user${n % 17}' region='region-${n % 7}' ` +
      `score='${n * 3}' flag='${n % 2 ? "true" : "false"}' ` +
      `tag='tag-${n % 11}' label='Label ${n}'>` +
      `<value>${n}</value></record>`;
  }).join("") +
  "</records>";

const PARAGRAPH =
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do " +
  "eiusmod tempor incididunt ut labore et dolore magna aliqua. ";

export const TEXT_HEAVY =
  "<document>" +
  Array.from({ length: 200 }, (_, i) =>
    `<paragraph id='p${i + 1}'>${PARAGRAPH.repeat(4)}Paragraph ${i + 1}.</paragraph>`).join("") +
  "</document>";

export const FIXTURES = {
  small: SMALL,
  medium: MEDIUM,
  "attr-heavy": ATTR_HEAVY,
  "text-heavy": TEXT_HEAVY,
};
