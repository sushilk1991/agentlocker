// Every agent has a pass: a glaze from the order it joined, and a key cut from
// its ID. The web app and the phone page draw the same one. It is decoration
// for recognition and carries no authority.
export interface Glaze {name: string; base: string; deep: string; ink: string}
export const glazes: Glaze[] = [
 {name: 'tangerine', base: '#FF7A33', deep: '#E8591C', ink: '#2B0F00'},
 {name: 'cobalt', base: '#2F4BE8', deep: '#1B2FB4', ink: '#FFFFFF'},
 {name: 'butter', base: '#FFC93C', deep: '#F0A500', ink: '#2B1D00'},
 {name: 'moss', base: '#0F7A55', deep: '#07573B', ink: '#FFFFFF'},
 {name: 'orchid', base: '#D58BFF', deep: '#B566E6', ink: '#25003D'},
 {name: 'sky', base: '#5CC8FF', deep: '#23A3E6', ink: '#00233A'},
 {name: 'pistachio', base: '#B9D86A', deep: '#93B83A', ink: '#1C2600'},
 {name: 'cherry', base: '#D92B4B', deep: '#A81434', ink: '#FFFFFF'},
];
export const glazeFor = (order: number) => glazes[Math.max(0, order) % glazes.length];

const bow = 'A28 28 0 1 1 55 21.4ZM22 25a9 9 0 1 0 .01 0Z';
/** A key in a 292 by 68 box: seven cuts, five depths each. Fill it with the even-odd rule. */
export function keyCut(id: string) {
 let seed = 0x811c9dc5;
 for (const character of id) seed = Math.imul(seed ^ character.codePointAt(0)!, 0x01000193) >>> 0;
 let path = 'M55 21.4H270L290 35L278 46.6H262', x = 262;
 for (let i = 0; i < 7; i++) {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  const depth = 3 + ((seed >>> 16) % 5) * 3;
  path += `L${x - depth * .7} ${46.6 - depth}h-7L${x - 26} 46.6`; x -= 26;
 }
 return path + 'H55' + bow;
}
export const keyBlank = 'M55 21.4H270L290 35L278 46.6H55' + bow;
