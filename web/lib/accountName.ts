// A WaterFlex account keeps its customer's name as one string. The work order form asks for a first and a last name,
// so the account's name is split: "Last, First" at the comma, otherwise the last word is the last name (with a
// suffix such as Jr. kept beside it) and the first word the first name. A lone middle initial is dropped; other
// middle words stay with the first name ("Mary Ann"). A name that cannot be split fills nothing.

const SUFFIXES = new Set(["JR", "SR", "II", "III", "IV", "V"]);
const isSuffix = (word: string) => SUFFIXES.has(word.replace(/\.$/, "").toUpperCase());
const isInitial = (word: string) => /^[A-Za-z]\.?$/.test(word);

export interface SplitName { firstName: string; lastName: string }

export function splitAccountName(name: string | null): SplitName | null {
  if (name === null) return null;
  const text = name.trim().replace(/\s+/g, " ");
  if (text === "") return null;
  if (text.includes(",")) {
    const [last, ...rest] = text.split(",").map(part => part.trim());
    const first = rest.join(" ").split(" ").filter(word => word !== "" && !isInitial(word));
    if (last === undefined || last === "" || first.length === 0) return null;
    return { firstName: first.join(" "), lastName: last };
  }
  const words = text.split(" ");
  const suffix = words.length > 2 && isSuffix(words.at(-1) ?? "") ? words.pop() : undefined;
  const last = words.pop();
  if (last === undefined || words.length === 0) return null;
  const first = words.filter((word, index) => index === 0 || !isInitial(word));
  return { firstName: first.join(" "), lastName: suffix === undefined ? last : `${last} ${suffix}` };
}

/** The contact fields an account fills in the work order form. */
export interface AccountContact { firstName: string; lastName: string; phone: string; email: string }
export const CONTACT_FIELDS = ["firstName", "lastName", "phone", "email"] as const;

/**
 * The form's contact fields once an account is chosen. A field takes the account's value when it is empty or still
 * holds what the previously chosen account filled; anything the dispatcher typed is kept. `filled` is what the account
 * gives (a field it has nothing for is ""), and is what the next choice compares against.
 */
export function refillContact(form: AccountContact, previous: AccountContact | null, filled: AccountContact): AccountContact {
  const next = { ...form };
  for (const field of CONTACT_FIELDS) {
    const untouched = form[field] === "" || (previous !== null && form[field] === previous[field]);
    if (untouched && filled[field] !== "") next[field] = filled[field];
    else if (untouched && previous !== null && form[field] === previous[field]) next[field] = "";
  }
  return next;
}
