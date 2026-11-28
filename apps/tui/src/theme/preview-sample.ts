/** Sample change drawn in the preview so every theme is judged on real diff colours. */
const SAMPLE: readonly {sign: ' ' | '-' | '+'; text: string}[] = [
  {sign: ' ', text: ' function greet() {'},
  {sign: '-', text: '  console.log("Hello, World!");'},
  {sign: '+', text: '  console.log("Hello, Cosmew!");'},
  {sign: ' ', text: ' }'},
];
export const SAMPLE_DIFF = '@@ -1,3 +1,3 @@\n' + SAMPLE.map(row => row.sign + row.text).join('\n');
