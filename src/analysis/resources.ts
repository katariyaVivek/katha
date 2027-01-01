// Generic, corpus-independent English linguistic resources for offline character discovery.
// Pure erasable TypeScript (Node 22 native type-stripping compatible). All entries are
// lowercase generic English words, standard honorifics, and common English diminutives.

export type TitleGroup =
  | 'male'
  | 'female-married'
  | 'female-unmarried'
  | 'female-any'
  | 'neutral';

/**
 * Post-nominal female married honorifics (e.g., "X Begum", "X Memsahib", "X Sahiba")
 * that mark the female spouse/lady rather than a surname shared with a male given name.
 */
export const POST_NOMINAL_FEMALE_HONORIFICS: ReadonlySet<string> = new Set([
  'begum',
  'memsahib',
  'sahiba',
]);

/**
 * Maps canonical lowercase honorifics (without trailing dot) to their compatibility group.
 * Prevents merging e.g. "Mr. Vance" with "Mrs. Vance" or "Miss Vance".
 */
export const HONORIFIC_GROUPS: ReadonlyMap<string, TitleGroup> = new Map<string, TitleGroup>([
  // Male honorifics and kinship/noble titles
  ['mr', 'male'],
  ['mister', 'male'],
  ['sir', 'male'],
  ['lord', 'male'],
  ['master', 'male'],
  ['monsieur', 'male'],
  ['signor', 'male'],
  ['herr', 'male'],
  ['don', 'male'],
  ['father', 'male'],
  ['fr', 'male'],
  ['brother', 'male'],
  ['uncle', 'male'],
  ['king', 'male'],
  ['prince', 'male'],
  ['duke', 'male'],
  ['count', 'male'],
  ['baron', 'male'],
  ['earl', 'male'],
  ['viscount', 'male'],
  ['marquis', 'male'],
  ['marquess', 'male'],
  ['archduke', 'male'],
  ['papa', 'male'],
  ['grandfather', 'male'],
  ['grandpa', 'male'],
  ['squire', 'male'],

  // Female married / senior honorifics
  ['mrs', 'female-married'],
  ['madam', 'female-married'],
  ['madame', 'female-married'],
  ['mme', 'female-married'],
  ['signora', 'female-married'],
  ['frau', 'female-married'],
  ['dona', 'female-married'],
  ['mistress', 'female-married'],
  ['mother', 'female-married'],
  ['aunt', 'female-married'],
  ['auntie', 'female-married'],
  ['queen', 'female-married'],
  ['duchess', 'female-married'],
  ['countess', 'female-married'],
  ['baroness', 'female-married'],
  ['marchioness', 'female-married'],
  ['lady', 'female-married'],
  ['widow', 'female-married'],
  ['mama', 'female-married'],
  ['mamma', 'female-married'],
  ['grandmother', 'female-married'],
  ['grandma', 'female-married'],

  // Female unmarried honorifics
  ['miss', 'female-unmarried'],
  ['mademoiselle', 'female-unmarried'],
  ['mlle', 'female-unmarried'],
  ['signorina', 'female-unmarried'],
  ['fraulein', 'female-unmarried'],
  ['princess', 'female-unmarried'],

  // Female any-marital-status honorifics
  ['ms', 'female-any'],
  ['sister', 'female-any'],
  ['dame', 'female-any'],

  // Gender-neutral professional, military, clerical, academic, and kinship titles
  ['dr', 'neutral'],
  ['doctor', 'neutral'],
  ['prof', 'neutral'],
  ['professor', 'neutral'],
  ['rev', 'neutral'],
  ['reverend', 'neutral'],
  ['capt', 'neutral'],
  ['captain', 'neutral'],
  ['col', 'neutral'],
  ['colonel', 'neutral'],
  ['maj', 'neutral'],
  ['major', 'neutral'],
  ['gen', 'neutral'],
  ['general', 'neutral'],
  ['lt', 'neutral'],
  ['lieut', 'neutral'],
  ['lieutenant', 'neutral'],
  ['sgt', 'neutral'],
  ['sergeant', 'neutral'],
  ['serjeant', 'neutral'],
  ['cpl', 'neutral'],
  ['corporal', 'neutral'],
  ['admiral', 'neutral'],
  ['commander', 'neutral'],
  ['brigadier', 'neutral'],
  ['inspector', 'neutral'],
  ['detective', 'neutral'],
  ['constable', 'neutral'],
  ['judge', 'neutral'],
  ['justice', 'neutral'],
  ['magistrate', 'neutral'],
  ['bishop', 'neutral'],
  ['archbishop', 'neutral'],
  ['archdeacon', 'neutral'],
  ['deacon', 'neutral'],
  ['canon', 'neutral'],
  ['dean', 'neutral'],
  ['vicar', 'neutral'],
  ['parson', 'neutral'],
  ['rector', 'neutral'],
  ['curate', 'neutral'],
  ['pastor', 'neutral'],
  ['abbot', 'neutral'],
  ['cardinal', 'neutral'],
  ['pope', 'neutral'],
  ['chief', 'neutral'],
  ['president', 'neutral'],
  ['governor', 'neutral'],
  ['mayor', 'neutral'],
  ['senator', 'neutral'],
  ['cousin', 'neutral'],
  ['nurse', 'neutral'],
  ['saint', 'neutral'],
  ['st', 'neutral'],
]);

/**
 * Canonicalize abbreviated honorifics so e.g. "Dr." and "Doctor" or "Capt." and "Captain"
 * compare equal during entity resolution.
 */
export const CANONICAL_TITLE_MAP: ReadonlyMap<string, string> = new Map<string, string>([
  ['mister', 'mr'],
  ['m', 'monsieur'],
  ['mme', 'madame'],
  ['mlle', 'mademoiselle'],
  ['dr', 'doctor'],
  ['prof', 'professor'],
  ['rev', 'reverend'],
  ['capt', 'captain'],
  ['col', 'colonel'],
  ['maj', 'major'],
  ['gen', 'general'],
  ['lt', 'lieutenant'],
  ['lieut', 'lieutenant'],
  ['sgt', 'sergeant'],
  ['serjeant', 'sergeant'],
  ['cpl', 'corporal'],
  ['fr', 'father'],
  ['st', 'saint'],
  ['auntie', 'aunt'],
  ['mamma', 'mama'],
]);

/**
 * Closed-class function words that cannot be part of a person's surname even after an honorific.
 */
export const FUNCTION_STOPWORDS: ReadonlySet<string> = new Set([
  'i', 'me', 'my', 'mine', 'myself',
  'you', 'your', 'yours', 'yourself',
  'he', 'him', 'his', 'himself',
  'she', 'her', 'hers', 'herself',
  'it', 'its', 'itself',
  'we', 'us', 'our', 'ours', 'ourselves',
  'they', 'them', 'their', 'theirs', 'themselves',
  'a', 'an', 'the', 'this', 'that', 'these', 'those',
  'and', 'but', 'or', 'nor', 'for', 'yet', 'so', 'if', 'as', 'at', 'by', 'in', 'of', 'on',
  'to', 'up', 'from', 'into', 'with', 'without', 'about', 'after', 'before', 'between',
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'shall', 'should', 'can', 'could',
  'not', 'no', 'yes', 'oh', 'ah', 'well', 'what', 'which', 'who', 'whom', 'whose', 'where', 'when', 'why', 'how',
  'here', 'there', 'then', 'now', 'very', 'quite', 'just', 'only', 'also', 'too',
]);

/**
 * Generic descriptive adjectives allowed in "the <adj> <role>" phrases (e.g. "the old man", "the little girl").
 */
export const ROLE_ADJECTIVES: ReadonlySet<string> = new Set([
  'old', 'young', 'little', 'big', 'small', 'tall', 'short', 'fat', 'thin',
  'elder', 'elderly', 'blind', 'deaf', 'poor', 'dark', 'fair', 'strange', 'new',
  'other', 'first', 'second', 'third', 'head', 'chief', 'senior', 'junior',
]);

/**
 * Abbreviations whose trailing period does NOT terminate a sentence.
 */
export const NON_TERMINAL_ABBREVIATIONS: ReadonlySet<string> = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'rev',
  'capt',
  'col',
  'maj',
  'gen',
  'lt',
  'lieut',
  'sgt',
  'cpl',
  'fr',
  'st',
  'mme',
  'mlle',
  'messrs',
  'hon',
  'esq',
  'jr',
  'sr',
  'no',
  'vol',
  'ch',
  'p',
  'pp',
  'etc',
  'vs',
]);

/**
 * Titles that frequently precede a given name directly (e.g. "Sir Alden", "Lady Mara",
 * "Miss Clara", "Uncle Jonas", "Aunt Vera", "Cousin Leo", "Father Paul").
 */
export const GIVEN_NAME_COMPATIBLE_TITLES: ReadonlySet<string> = new Set([
  'sir',
  'lady',
  'lord',
  'miss',
  'mademoiselle',
  'signorina',
  'master',
  'mistress',
  'prince',
  'princess',
  'king',
  'queen',
  'uncle',
  'aunt',
  'cousin',
  'father',
  'mother',
  'brother',
  'sister',
  'saint',
  'nurse',
  'dame',
]);

/**
 * Lowercase particles allowed inside multi-word surnames (e.g. "de la Roche", "van der Berg").
 */
export const NAME_PARTICLES: ReadonlySet<string> = new Set([
  'de',
  'la',
  'le',
  'du',
  'des',
  'van',
  'von',
  'der',
  'den',
  'da',
  'di',
  'del',
  'della',
  'mac',
  'mc',
]);

/**
 * Standard English given-name / diminutive equivalence groups (all lowercase).
 * Each group maps a canonical given name and its common nicknames/diminutives together.
 */
const DIMINUTIVE_GROUPS: readonly (readonly string[])[] = [
  ['abigail', 'abby', 'abbie', 'gail'],
  ['abraham', 'abe'],
  ['agatha', 'aggie'],
  ['agnes', 'aggie', 'nessie'],
  ['albert', 'al', 'bert', 'bertie'],
  ['alexander', 'alex', 'alec', 'sandy', 'xander'],
  ['alexandra', 'alex', 'lexi', 'sandra', 'sandy'],
  ['alfred', 'alf', 'alfie', 'fred', 'freddie'],
  ['alice', 'allie', 'ally'],
  ['amanda', 'mandy'],
  ['amelia', 'amy', 'millie', 'milly'],
  ['andrew', 'andy', 'drew'],
  ['ann', 'anna', 'anne', 'annie', 'nancy', 'nan', 'nanny', 'nanette'],
  ['anthony', 'tony'],
  ['archibald', 'archie'],
  ['arthur', 'artie'],
  ['augustus', 'gus'],
  ['barbara', 'barb', 'barbie', 'babs'],
  ['beatrice', 'bea', 'trixie', 'trish'],
  ['benjamin', 'ben', 'benny', 'benji'],
  ['bernard', 'bernie'],
  ['bridget', 'biddy', 'bridie'],
  ['caroline', 'carol', 'carrie', 'caddy', 'lina'],
  ['catherine', 'katherine', 'katharine', 'kate', 'katie', 'kathy', 'kitty', 'cathy', 'cat', 'kay', 'kit'],
  ['cecilia', 'cecelia', 'cissy', 'sissy', 'celia'],
  ['charles', 'charlie', 'charley', 'chuck', 'chas'],
  ['charlotte', 'lottie', 'charlie', 'lotta'],
  ['christina', 'christine', 'chris', 'chrissie', 'tina'],
  ['christopher', 'chris', 'kit'],
  ['clara', 'claire', 'clare'],
  ['constance', 'connie'],
  ['daniel', 'dan', 'danny'],
  ['david', 'dave', 'davey', 'davy'],
  ['deborah', 'deb', 'debbie'],
  ['dorothy', 'dot', 'dotty', 'dolly', 'dora'],
  ['edmund', 'ed', 'eddie', 'ned', 'ted'],
  ['edward', 'ed', 'eddie', 'eddy', 'ned', 'ted', 'teddy'],
  ['edwin', 'ed', 'eddie', 'ned'],
  ['eleanor', 'elinor', 'ellie', 'ella', 'nell', 'nellie', 'nelly', 'nora'],
  ['elizabeth', 'liz', 'lizzy', 'lizzie', 'beth', 'betty', 'betsy', 'bess', 'bessie', 'eliza', 'libby', 'liza'],
  ['emily', 'em', 'emmy', 'millie'],
  ['emma', 'em', 'emmy'],
  ['esther', 'essie', 'hetty'],
  ['eugene', 'gene'],
  ['evelyn', 'evie'],
  ['florence', 'flo', 'flossie', 'florie'],
  ['frances', 'fanny', 'fannie', 'fran', 'frankie'],
  ['francis', 'frank', 'frankie'],
  ['frederick', 'fred', 'freddy', 'freddie', 'fritz'],
  ['gabriel', 'gabe'],
  ['geoffrey', 'jeffrey', 'geoff', 'jeff'],
  ['george', 'georgie', 'geordie'],
  ['georgiana', 'georgina', 'georgie', 'gina'],
  ['gertrude', 'gertie', 'trudy'],
  ['gilbert', 'gil', 'bert'],
  ['gregory', 'greg'],
  ['hannah', 'nan', 'nanny'],
  ['harold', 'hal'],
  ['harriet', 'hattie', 'hatty'],
  ['helen', 'helena', 'nell', 'nellie', 'lena'],
  ['henrietta', 'hetty', 'ettie', 'netta'],
  ['henry', 'harry', 'hank'],
  ['herbert', 'herb', 'bert', 'bertie'],
  ['horace', 'horry'],
  ['hugh', 'hughie'],
  ['humphrey', 'humph'],
  ['isabella', 'isabel', 'bella', 'belle', 'izzy'],
  ['jacob', 'jake'],
  ['james', 'jim', 'jimmy', 'jimmie', 'jamie', 'jem'],
  ['jane', 'jenny', 'jennie', 'janey'],
  ['jennifer', 'jen', 'jenny'],
  ['jeremiah', 'jerry'],
  ['jessica', 'jess', 'jessie'],
  ['joanna', 'johanna', 'joan', 'jo'],
  ['john', 'jack', 'johnny', 'johnnie'],
  ['jonathan', 'jon', 'jonny'],
  ['joseph', 'joe', 'joey'],
  ['josephine', 'jo', 'josie'],
  ['joshua', 'josh'],
  ['judith', 'judy', 'jude'],
  ['julia', 'juliet', 'julie', 'jules'],
  ['julian', 'jules'],
  ['kenneth', 'ken', 'kenny'],
  ['laura', 'laurie', 'lolly'],
  ['lawrence', 'laurence', 'larry', 'laurie'],
  ['leonard', 'len', 'lenny', 'leo'],
  ['lillian', 'lilian', 'lily', 'lilly', 'lil'],
  ['louis', 'lewis', 'lou', 'louie'],
  ['louisa', 'louise', 'lou', 'lulu'],
  ['lucy', 'lucia', 'lu'],
  ['lydia', 'lyddy'],
  ['madeline', 'magdalene', 'maddy', 'maddie', 'lena'],
  ['margaret', 'maggie', 'meg', 'peggy', 'peg', 'marge', 'margie', 'greta', 'rita', 'daisy'],
  ['maria', 'mary', 'polly', 'may', 'mae', 'mamie'],
  ['martha', 'patty', 'patsy', 'mattie', 'marty'],
  ['martin', 'marty'],
  ['matilda', 'tilly', 'mattie', 'maud', 'maude'],
  ['matthew', 'matt', 'matty'],
  ['maurice', 'morris', 'maury'],
  ['michael', 'mike', 'mick', 'mickey'],
  ['millicent', 'millie', 'milly'],
  ['nathaniel', 'nathan', 'nate', 'nat'],
  ['nicholas', 'nick', 'nicky'],
  ['oliver', 'ollie', 'noll'],
  ['patricia', 'pat', 'patty', 'trish'],
  ['patrick', 'pat', 'paddy'],
  ['pauline', 'paula', 'polly'],
  ['penelope', 'penny'],
  ['peter', 'pete'],
  ['philip', 'phillip', 'phil', 'pip'],
  ['priscilla', 'prissy', 'cilla'],
  ['rachel', 'rae'],
  ['raymond', 'ray'],
  ['rebecca', 'becky', 'becca'],
  ['reginald', 'reg', 'reggie'],
  ['richard', 'dick', 'dickie', 'rick', 'ricky', 'rich', 'richie'],
  ['robert', 'rob', 'robbie', 'bob', 'bobby', 'bert', 'bertie', 'robin'],
  ['roderick', 'rod', 'roddy'],
  ['ronald', 'ron', 'ronnie'],
  ['rosalind', 'rosalie', 'rose', 'rosie'],
  ['samuel', 'sam', 'sammy'],
  ['sarah', 'sally', 'sadie'],
  ['sebastian', 'seb'],
  ['sophia', 'sophie'],
  ['stephen', 'steven', 'steve', 'stevie'],
  ['susan', 'susanna', 'susannah', 'sue', 'susie', 'suzy', 'sukey'],
  ['teresa', 'theresa', 'terry', 'tess', 'tessie'],
  ['theodore', 'ted', 'teddy', 'theo'],
  ['thomas', 'tom', 'tommy'],
  ['timothy', 'tim', 'timmy'],
  ['victoria', 'vicky', 'vic'],
  ['vincent', 'vince', 'vinny'],
  ['virginia', 'ginny', 'ginger'],
  ['walter', 'walt', 'wally'],
  ['wilhelmina', 'mina', 'minnie', 'willie'],
  ['william', 'will', 'willie', 'willy', 'bill', 'billy', 'liam'],
  ['winifred', 'winnie', 'freddie'],
  ['zachary', 'zach', 'zack'],
];

const diminutiveIndex = new Map<string, Set<string>>();
for (const group of DIMINUTIVE_GROUPS) {
  for (const name of group) {
    let equivalents = diminutiveIndex.get(name);
    if (!equivalents) {
      equivalents = new Set<string>();
      diminutiveIndex.set(name, equivalents);
    }
    for (const other of group) {
      equivalents.add(other);
    }
  }
}

export function areGivenNamesEquivalent(a: string, b: string): boolean {
  if (a === b) return true;
  const setA = diminutiveIndex.get(a);
  return setA !== undefined && setA.has(b);
}

export function getDiminutiveEquivalents(name: string): ReadonlySet<string> | undefined {
  return diminutiveIndex.get(name);
}

/**
 * Book-structure, illustration, and publishing metadata words that are never
 * standalone character names.
 */
export const BOOK_METADATA_STOPWORDS: ReadonlySet<string> = new Set([
  'chapter', 'chapters', 'book', 'part', 'volume', 'letter', 'section', 'prologue', 'epilogue',
  'contents', 'preface', 'introduction', 'foreword', 'afterword', 'appendix', 'index',
  'note', 'notes', 'footnote', 'footnotes', 'endnote', 'endnotes', 'end',
  'act', 'scene', 'stanza', 'canto', 'verse', 'page', 'line',
  'copyright', 'copyrighted', 'rights', 'reserved', 'trademark', 'license', 'licence', 'permission',
  'illustration', 'illustrations', 'illustrated', 'illustrator', 'frontispiece',
  'figure', 'figures', 'fig', 'plate', 'plates', 'caption', 'captions', 'credit', 'credits',
  'publisher', 'publishers', 'published', 'publishing', 'publication',
  'edition', 'editions', 'editor', 'editors', 'edited',
  'printer', 'printed', 'printing', 'press', 'reprint', 'reprinted',
  'engraving', 'engravings', 'engraved', 'engraver',
  'portrait', 'portraits', 'vignette', 'tailpiece', 'headpiece',
  'colophon', 'imprint', 'dedication', 'acknowledgments', 'acknowledgements',
  'bibliography', 'glossary', 'errata', 'addenda', 'addendum', 'corrigenda',
  'transcriber', 'transcribed', 'gutenberg', 'ebook', 'etext',
  'title', 'subtitle', 'diagram', 'photograph', 'photo', 'image', 'picture', 'drawing', 'sketch',
]);

/**
 * Common English words that should never be treated as standalone person names.
 * Stored lowercase so they apply uniformly regardless of capitalization.
 */
export const STOPWORDS: ReadonlySet<string> = new Set([
  ...BOOK_METADATA_STOPWORDS,
  // Pronouns, determiners, articles
  'i', 'me', 'my', 'mine', 'myself',
  'you', 'your', 'yours', 'yourself', 'yourselves',
  'he', 'him', 'his', 'himself',
  'she', 'her', 'hers', 'herself',
  'it', 'its', 'itself',
  'we', 'us', 'our', 'ours', 'ourselves',
  'they', 'them', 'their', 'theirs', 'themselves',
  'a', 'an', 'the', 'this', 'that', 'these', 'those',
  'some', 'any', 'no', 'none', 'all', 'both', 'each', 'every', 'either', 'neither',
  'many', 'much', 'more', 'most', 'few', 'several', 'other', 'another', 'such', 'own',
  'what', 'which', 'who', 'whom', 'whose', 'whatever', 'whichever', 'whoever',
  'someone', 'somebody', 'something', 'anyone', 'anybody', 'anything',
  'everyone', 'everybody', 'everything', 'nobody', 'nothing', 'nowhere',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'twenty', 'thirty', 'forty', 'fifty', 'hundred', 'thousand', 'million',
  'first', 'second', 'third', 'fourth', 'fifth', 'last', 'next',

  // Conjunctions, prepositions, adverbs, interjections
  'and', 'but', 'or', 'nor', 'for', 'yet', 'so', 'if', 'unless', 'until', 'while', 'whilst',
  'although', 'though', 'because', 'since', 'whether', 'whereas', 'wherever', 'whenever',
  'lest', 'albeit', 'wherefore', 'notwithstanding',
  'as', 'at', 'by', 'in', 'of', 'on', 'to', 'up', 'down', 'out', 'off', 'from', 'into',
  'onto', 'over', 'under', 'above', 'below', 'between', 'among', 'amongst', 'through',
  'throughout', 'during', 'before', 'after', 'behind', 'beyond', 'within', 'without',
  'with', 'upon', 'about', 'against', 'around', 'beside', 'besides', 'across', 'along',
  'toward', 'towards', 'near', 'past', 'underneath', 'beneath', 'except', 'concerning',
  'here', 'there', 'where', 'when', 'why', 'how', 'then', 'now', 'soon', 'later', 'early',
  'always', 'never', 'often', 'sometimes', 'seldom', 'rarely', 'already', 'still', 'just',
  'only', 'even', 'also', 'too', 'very', 'quite', 'rather', 'almost', 'nearly', 'enough',
  'not', 'perhaps', 'maybe', 'probably', 'possibly', 'certainly', 'surely', 'indeed',
  'however', 'therefore', 'thus', 'hence', 'moreover', 'furthermore', 'nevertheless',
  'nonetheless', 'meanwhile', 'otherwise', 'instead', 'actually', 'really', 'truly',
  'hitherto', 'henceforth', 'hereafter', 'thereafter', 'thereupon', 'whereupon',
  'likewise', 'accordingly', 'consequently', 'subsequently', 'previously', 'formerly',
  'lately', 'recently', 'nowadays',
  'suddenly', 'presently', 'immediately', 'instantly', 'gradually', 'slowly', 'quickly',
  'finally', 'eventually', 'naturally', 'evidently', 'apparently', 'obviously', 'clearly',
  'fortunately', 'unfortunately', 'strangely', 'curiously', 'happily', 'sadly', 'softly',
  'quietly', 'gently', 'simply', 'merely', 'barely', 'hardly', 'scarcely', 'exactly',
  'precisely', 'especially', 'particularly', 'generally', 'usually', 'mostly', 'partly',
  'altogether', 'entirely', 'completely', 'utterly', 'wholly', 'absolutely', 'perfectly',
  'yes', 'yea', 'aye', 'ay', 'nay', 'no', 'oh', 'ah', 'aha', 'alas', 'eh', 'er', 'hm', 'hmm',
  'ha', 'hah', 'ugh', 'ow', 'humph', 'hmph', 'phoo', 'pshaw', 'tut', 'pish', 'bah', 'fie',
  'well', 'hello', 'hallo', 'hullo', 'hey', 'hi', 'goodbye', 'good-bye', 'farewell', 'please', 'thanks',
  'good-morning', 'good-evening', 'good-night', 'good-afternoon',
  'thank', 'pardon', 'sorry', 'excuse', 'pray', 'anyhow', 'anyway',
  'nonsense', 'rubbish', 'bravo', 'hurrah', 'hush', 'jove',
  'hark', 'behold', 'lo', 'come', 'wait', 'stop', 'listen', 'look', 'see', 'hear',

  // Common auxiliaries and verbs
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'having', 'do', 'does', 'did', 'doing', 'done',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'ought',
  'let', 'lets', 'make', 'made', 'take', 'took', 'give', 'gave', 'get', 'got', 'go', 'went',
  'gone', 'come', 'came', 'say', 'said', 'tell', 'told', 'ask', 'asked', 'know', 'knew',
  'think', 'thought', 'feel', 'felt', 'seem', 'seemed', 'find', 'found', 'keep', 'kept',
  'leave', 'left', 'put', 'set', 'bring', 'brought', 'begin', 'began', 'stand', 'stood',
  'sit', 'sat', 'turn', 'turned', 'run', 'ran', 'walk', 'walked', 'speak', 'spoke',
  'talk', 'talked', 'read', 'write', 'wrote', 'hear', 'heard', 'watch', 'watched',
  'remember', 'forget', 'believe', 'suppose', 'imagine', 'wonder', 'understand', 'mean',

  // Common adjectives
  'good', 'bad', 'great', 'small', 'little', 'big', 'large', 'long', 'short', 'tall',
  'high', 'low', 'old', 'new', 'young', 'dear', 'naughty', 'poor', 'rich', 'sweet', 'fine', 'fair',
  'true', 'false', 'right', 'wrong', 'best', 'better', 'worst', 'worse', 'same', 'different',
  'real', 'certain', 'sure', 'clear', 'full', 'empty', 'open', 'closed', 'free', 'ready',
  'able', 'possible', 'impossible', 'necessary', 'important', 'strange', 'curious', 'wonderful',
  'terrible', 'horrible', 'dreadful', 'awful', 'beautiful', 'pretty', 'handsome', 'lovely',
  'happy', 'glad', 'sad', 'sorry', 'angry', 'afraid', 'tired', 'quiet', 'silent', 'dark',
  'stupid', 'foolish', 'silly',
  'bright', 'light', 'heavy', 'warm', 'cold', 'hot', 'cool', 'fresh', 'clean', 'white',
  'black', 'red', 'blue', 'green', 'yellow', 'brown', 'grey', 'gray', 'gold', 'silver',
  'whole', 'entire', 'single', 'double', 'half', 'public', 'private', 'common', 'general',
  'special', 'particular', 'usual', 'ordinary', 'human', 'modern', 'ancient', 'early', 'late',

  // Time, calendar, holidays, structural book words
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'mondays', 'tuesdays', 'wednesdays', 'thursdays', 'fridays', 'saturdays', 'sundays',
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september',
  'october', 'november', 'december',
  'spring', 'summer', 'autumn', 'winter',
  'morning', 'afternoon', 'evening', 'night', 'midnight', 'noon', 'dawn', 'dusk', 'twilight',
  'today', 'to-day', 'tomorrow', 'to-morrow', 'yesterday', 'tonight', 'to-night', 'day', 'days', 'week', 'weeks', 'month',
  'months', 'year', 'years', 'hour', 'hours', 'minute', 'minutes', 'moment', 'time', 'times',
  'christmas', 'easter', 'thanksgiving', 'pentecost', 'lent', 'sabbath',
  'chapter', 'book', 'part', 'volume', 'letter', 'section', 'prologue', 'epilogue',
  'contents', 'preface', 'introduction', 'appendix', 'index', 'note', 'notes', 'end',
  'act', 'scene', 'stanza', 'canto', 'verse', 'page', 'line',

  // Religious / abstract / non-person exclamations
  'god', 'heaven', 'heavens', 'hell', 'christ', 'jesus', 'almighty', 'providence', 'bible',
  'scripture', 'gospel', 'church', 'nature', 'fate', 'destiny', 'fortune', 'death', 'life',
  'love', 'truth', 'beauty', 'justice', 'mercy', 'grace', 'peace', 'war', 'world', 'earth',
  'sun', 'moon', 'sky', 'sea', 'ocean', 'river', 'mountain', 'forest', 'wood', 'woods',
  'house', 'home', 'room', 'door', 'window', 'table', 'chair', 'bed', 'fire', 'water',
  'hand', 'hands', 'head', 'face', 'eyes', 'voice', 'heart', 'mind', 'soul', 'body',
  'word', 'words', 'thing', 'things', 'way', 'place', 'side', 'point', 'fact', 'matter',
  'case', 'question', 'answer', 'reason', 'idea', 'thought', 'feeling', 'sense', 'kind',
  'sort', 'man', 'men', 'woman', 'women', 'boy', 'boys', 'girl', 'girls', 'child', 'children',
  'people', 'person', 'family', 'friend', 'friends', 'crowd', 'company', 'party', 'comrade', 'comrades',
  'gentleman', 'gentlemen', 'ladies', 'sir', 'madam', 'ma', 'pa',
  'art', 'music', 'poetry', 'science', 'history', 'philosophy', 'religion', 'politics', 'opera',
  'gothic', 'renaissance', 'medieval', 'victorian', 'classical',

  // Nationalities, languages, major countries & cities (standalone)
  'english', 'british', 'american', 'americans',
  'french', 'german', 'germans', 'italian', 'italians',
  'spanish', 'russian', 'russians', 'persian', 'persians',
  'indian', 'indians', 'chinese', 'japanese', 'irish', 'scottish', 'welsh', 'dutch', 'swiss', 'austrian',
  'belgian', 'greek', 'roman', 'latin', 'european', 'african', 'asian', 'oriental', 'western',
  'eastern', 'northern', 'southern', 'north', 'south', 'east', 'west',
  'christian', 'christians', 'catholic', 'protestant', 'jewish', 'muslim', 'hindu', 'buddhist', 'anglican',
  'san', 'santa',
  'england', 'britain', 'scotland', 'ireland', 'wales', 'france', 'germany', 'italy', 'spain',
  'russia', 'europe', 'america', 'india', 'china', 'japan', 'egypt', 'canada', 'australia',
  'switzerland', 'austria', 'belgium', 'holland', 'greece', 'turkey', 'poland', 'sweden',
  'norway', 'denmark', 'portugal', 'mexico', 'brazil', 'africa', 'asia',
  'london', 'paris', 'rome', 'venice', 'florence', 'vienna', 'berlin', 'moscow', 'madrid',
  'oxford', 'cambridge', 'edinburgh', 'dublin', 'boston', 'chicago', 'washington', 'philadelphia',
  'manchester', 'liverpool', 'birmingham', 'bristol', 'bath', 'brighton', 'york', 'canterbury',
  'madras', 'bombay', 'calcutta', 'delhi', 'simla', 'cairo', 'athens', 'naples', 'milan',
]);

/**
 * Location, building, geographic, and institution suffix words.
 * A multi-word capitalized phrase ending in one of these (without a leading person honorific)
 * is treated as a place/organization rather than a person.
 */
export const NON_PERSON_SUFFIXES: ReadonlySet<string> = new Set([
  'street', 'road', 'lane', 'drive', 'square', 'park', 'house', 'hall', 'court', 'avenue', 'bridge',
  'hotel', 'church', 'abbey', 'castle', 'palace', 'college', 'school', 'university',
  'hospital', 'station', 'garden', 'gardens', 'hill', 'hills', 'river', 'lake', 'sea',
  'ocean', 'island', 'islands', 'bay', 'club', 'bank', 'theatre', 'theater', 'opera',
  'inn', 'tavern', 'cafe', 'terrace', 'row', 'walk', 'way', 'place', 'lodge', 'cottage',
  'manor', 'villa', 'rectory', 'vicarage', 'parsonage', 'farm', 'mill', 'mills', 'green',
  'common', 'heath', 'moor', 'downs', 'forest', 'wood', 'woods', 'mount', 'mountain',
  'mountains', 'valley', 'creek', 'brook', 'falls', 'springs', 'beach', 'coast', 'shore',
  'harbour', 'harbor', 'port', 'gate', 'cross', 'market', 'exchange', 'dock', 'wharf',
  'pier', 'yard', 'alley', 'passage', 'building', 'buildings', 'chambers', 'mansions',
  'towers', 'heights', 'shire', 'county', 'province', 'district', 'peninsula', 'cape',
  'gulf', 'strait', 'channel', 'canal', 'railway', 'railroad', 'line', 'company',
  'corporation', 'association', 'society', 'institute', 'academy', 'museum', 'gallery',
  'library', 'asylum', 'prison', 'gaol', 'jail', 'barracks', 'fort', 'camp', 'cathedral',
  'chapel', 'temple', 'mosque', 'synagogue', 'monastery', 'convent', 'priory', 'seminary',
  'parish', 'village', 'town', 'city', 'state', 'states', 'kingdom', 'empire', 'republic',
  'gazette', 'chronicle', 'journal', 'review', 'magazine', 'times', 'post', 'herald',
  'war', 'battle', 'treaty', 'act', 'bill', 'committee', 'council', 'parliament', 'senate',
  'ministry', 'department', 'office', 'bureau', 'agency', 'commission', 'board', 'party',
  'regiment', 'division', 'brigade', 'corps', 'fleet', 'navy', 'army', 'guard',
  'day', 'night', 'eve', 'morning', 'evening', 'sunday', 'monday', 'tuesday', 'wednesday',
  'thursday', 'friday', 'saturday',
  'cave', 'caves', 'grange', 'corner', 'end', 'case', 'hands', 'circus', 'crescent', 'mews',
  'quay', 'junction', 'depot', 'terminus', 'boulevard', 'parade', 'promenade', 'embankment',
  'arcade', 'piazza', 'plaza', 'rue', 'affair', 'scandal', 'trial', 'murder', 'poisoning', 'incident',
  'press', 'publisher', 'publishers', 'publishing', 'edition', 'copyright', 'illustration', 'frontispiece', 'contents',
]);

/**
 * Spatial prepositions that strongly signal a following single capitalized word
 * (without a title or human verb context) is a location rather than a person.
 */
export const SPATIAL_PREPOSITIONS: ReadonlySet<string> = new Set([
  'in', 'at', 'from', 'into', 'near', 'through', 'across', 'beyond', 'via',
]);

/**
 * Common speech and narrative action verbs that strongly signal an immediately preceding
 * (or following, in inverted dialogue tags) capitalized word is a person's name.
 */
export const PERSON_SIGNAL_VERBS: ReadonlySet<string> = new Set([
  'said', 'says', 'asked', 'asks', 'replied', 'replies', 'answered', 'answers',
  'cried', 'cries', 'exclaimed', 'whispered', 'murmured', 'muttered', 'shouted',
  'called', 'added', 'continued', 'began', 'interrupted', 'observed', 'remarked',
  'declared', 'explained', 'insisted', 'repeated', 'suggested', 'agreed', 'admitted',
  'confessed', 'protested', 'demanded', 'inquired', 'enquired', 'responded', 'returned',
  'retorted', 'snapped', 'sighed', 'groaned', 'laughed', 'smiled', 'grinned', 'frowned',
  'nodded', 'shook', 'shrugged', 'stared', 'gazed', 'glanced', 'looked', 'turned',
  'walked', 'stepped', 'ran', 'hurried', 'rushed', 'entered', 'left', 'rose', 'stood',
  'sat', 'knelt', 'leaned', 'paused', 'hesitated', 'waited', 'listened', 'watched',
  'thought', 'felt', 'knew', 'remembered', 'wondered', 'believed', 'hoped', 'feared',
  'wished', 'wanted', 'loved', 'hated', 'liked', 'disliked', 'dreaded', 'longed',
  'spoke', 'talked', 'told', 'heard', 'saw', 'found', 'took', 'gave', 'held', 'kept',
  'put', 'made',
]);

/**
 * Generic human role/title nouns eligible for "the <Role>" character references
 * when capitalized (e.g. "the Captain", "the Duchess") or adjacent to a speech verb.
 */
export const GENERIC_ROLE_NOUNS: ReadonlySet<string> = new Set([
  'captain', 'colonel', 'major', 'general', 'lieutenant', 'sergeant', 'corporal', 'admiral',
  'commander', 'brigadier', 'subaltern', 'ensign', 'trooper', 'sentry',
  'officer', 'soldier', 'sailor', 'inspector', 'detective', 'constable',
  'policeman', 'watchman', 'guard', 'warden', 'warder', 'jailer', 'gaoler',
  'doctor', 'physician', 'surgeon', 'apothecary',
  'professor', 'teacher', 'master', 'mistress', 'governess', 'tutor', 'headmaster', 'schoolmaster', 'scholar',
  'king', 'queen', 'prince', 'princess', 'duke', 'duchess', 'count', 'countess', 'baron',
  'baroness', 'earl', 'viscount', 'marquis', 'marquess', 'marchioness', 'archduke',
  'lord', 'lady', 'dame', 'squire', 'baronet', 'knight', 'knave', 'emperor', 'empress',
  'judge', 'magistrate', 'lawyer', 'solicitor', 'barrister', 'clerk', 'mayor', 'governor',
  'president', 'senator', 'chairman', 'chief', 'sheriff', 'bailiff', 'beadle', 'sexton',
  'coroner', 'official', 'secretary', 'superintendent', 'commissionaire', 'executioner',
  'bishop', 'archbishop', 'archdeacon', 'deacon', 'dean', 'canon', 'vicar', 'parson',
  'rector', 'curate', 'pastor', 'priest', 'clergyman', 'minister', 'chaplain', 'monk', 'nun',
  'abbot', 'friar', 'cardinal', 'pope', 'missionary', 'verger', 'usher',
  'butler', 'footman', 'coachman', 'cabman', 'driver', 'maid', 'housemaid', 'parlormaid',
  'parlourmaid', 'chambermaid', 'barmaid', 'nursemaid', 'housekeeper', 'cook', 'servant',
  'gardener', 'porter', 'waiter', 'waitress', 'barman', 'bartender', 'attendant', 'valet',
  'steward', 'stewardess', 'nurse', 'matron', 'landlord', 'landlady', 'innkeeper', 'keeper',
  'gamekeeper', 'gatekeeper', 'host', 'hostess', 'shopkeeper', 'merchant',
  'banker', 'baker', 'butcher', 'tailor', 'shoemaker', 'cobbler', 'blacksmith', 'carpenter',
  'tinker', 'pedlar', 'peddler', 'barber', 'dressmaker', 'milliner', 'seamstress',
  'boatman', 'ferryman', 'workman', 'tradesman', 'postman', 'navvy', 'labourer', 'laborer',
  'farmer', 'fisherman', 'painter', 'artist', 'poet',
  'writer', 'musician', 'actor', 'actress', 'singer', 'messenger', 'assistant', 'manager',
  'stranger', 'visitor', 'guest', 'traveller', 'traveler', 'passenger', 'student', 'apprentice',
  'prisoner', 'witness', 'widow', 'orphan', 'beggar', 'tramp', 'thief', 'robber', 'burglar',
  'boy', 'girl', 'man', 'woman', 'child', 'baby', 'youth', 'gentleman', 'fellow',
  'father', 'mother', 'brother', 'sister', 'uncle', 'aunt', 'cousin', 'grandfather',
  'grandmother', 'husband', 'wife', 'son', 'daughter', 'nephew', 'niece',
]);

/**
 * Broad demographic nouns (e.g. "man", "girl", "gentleman") that refer to unnamed or context-dependent
 * people rather than distinct standalone character roles. Mapped to their conventional grammatical gender
 * so unpromoted phrases like "said the old man" or "replied the girl" resolve as gendered anaphora.
 * Note: "lady" also remains in GENERIC_ROLE_NOUNS / HONORIFIC_GROUPS for capitalized titles ("the Lady").
 */
export const GENERIC_DEMOGRAPHIC_NOUNS: ReadonlyMap<string, InferredGender> = new Map([
  ['man', 'male'],
  ['boy', 'male'],
  ['youth', 'male'],
  ['gentleman', 'male'],
  ['fellow', 'male'],
  ['lad', 'male'],
  ['woman', 'female'],
  ['girl', 'female'],
  ['lady', 'female'],
  ['lass', 'female'],
  ['maiden', 'female'],
  ['child', 'unknown'],
  ['baby', 'unknown'],
]);

export function canonicalizeTitle(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/\.+$/, '');
  return CANONICAL_TITLE_MAP.get(cleaned) ?? cleaned;
}

export function getTitleGroup(raw: string): TitleGroup | null {
  const cleaned = raw.toLowerCase().replace(/\.+$/, '');
  return HONORIFIC_GROUPS.get(cleaned) ?? null;
}

export function areTitleGroupsCompatible(a: TitleGroup | null, b: TitleGroup | null): boolean {
  if (a === null || b === null) return true;
  if (a === 'neutral' || b === 'neutral') return true;
  if (a === b) return true;
  if (a === 'female-any' && (b === 'female-married' || b === 'female-unmarried')) return true;
  if (b === 'female-any' && (a === 'female-married' || a === 'female-unmarried')) return true;
  return false;
}

export type InferredGender = 'male' | 'female' | 'unknown';

export function genderFromTitleGroup(group: TitleGroup | null): InferredGender {
  if (group === 'male') return 'male';
  if (group === 'female-married' || group === 'female-unmarried' || group === 'female-any') {
    return 'female';
  }
  return 'unknown';
}

/**
 * Generic English speech and utterance verbs used to identify explicit dialogue attribution tags.
 */
export const SPEECH_VERBS: ReadonlySet<string> = new Set([
  'said', 'says', 'saying',
  'replied', 'replies', 'replying',
  'asked', 'asks', 'asking',
  'answered', 'answers', 'answering',
  'cried', 'cries', 'crying',
  'exclaimed', 'exclaims', 'exclaiming',
  'whispered', 'whispers', 'whispering',
  'murmured', 'murmurs', 'murmuring',
  'muttered', 'mutters', 'muttering',
  'mumbled', 'mumbles', 'mumbling',
  'shouted', 'shouts', 'shouting',
  'yelled', 'yells', 'yelling',
  'screamed', 'screams', 'screaming',
  'shrieked', 'shrieks', 'shrieking',
  'called', 'calls', 'calling',
  'added', 'adds', 'adding',
  'continued', 'continues', 'continuing',
  'began', 'begins', 'beginning',
  'resumed', 'resumes', 'resuming',
  'concluded', 'concludes', 'concluding',
  'finished', 'finishes', 'finishing',
  'interrupted', 'interrupts', 'interrupting',
  'interposed', 'interposes', 'interposing',
  'observed', 'observes', 'observing',
  'remarked', 'remarks', 'remarking',
  'commented', 'comments', 'commenting',
  'noted', 'notes', 'noting',
  'declared', 'declares', 'declaring',
  'stated', 'states', 'stating',
  'announced', 'announces', 'announcing',
  'explained', 'explains', 'explaining',
  'insisted', 'insists', 'insisting',
  'persisted', 'persists', 'persisting',
  'repeated', 'repeats', 'repeating',
  'echoed', 'echoes', 'echoing',
  'suggested', 'suggests', 'suggesting',
  'proposed', 'proposes', 'proposing',
  'agreed', 'agrees', 'agreeing',
  'assented', 'assents', 'assenting',
  'consented', 'consents', 'consenting',
  'concurred', 'concurs', 'concurring',
  'admitted', 'admits', 'admitting',
  'confessed', 'confesses', 'confessing',
  'acknowledged', 'acknowledges', 'acknowledging',
  'protested', 'protests', 'protesting',
  'objected', 'objects', 'objecting',
  'demanded', 'demands', 'demanding',
  'inquired', 'inquires', 'inquiring',
  'enquired', 'enquires', 'enquiring',
  'questioned', 'questions', 'questioning',
  'queried', 'queries', 'querying',
  'responded', 'responds', 'responding',
  'returned', 'returns', 'returning',
  'retorted', 'retorts', 'retorting',
  'rejoined', 'rejoins', 'rejoining',
  'snapped', 'snaps', 'snapping',
  'barked', 'barks', 'barking',
  'growled', 'growls', 'growling',
  'snarled', 'snarls', 'snarling',
  'hissed', 'hisses', 'hissing',
  'roared', 'roars', 'roaring',
  'bellowed', 'bellows', 'bellowing',
  'thundered', 'thunders', 'thundering',
  'boomed', 'booms', 'booming',
  'sighed', 'sighs', 'sighing',
  'groaned', 'groans', 'groaning',
  'moaned', 'moans', 'moaning',
  'gasped', 'gasps', 'gasping',
  'sobbed', 'sobs', 'sobbing',
  'breathed', 'breathes', 'breathing',
  'panted', 'pants', 'panting',
  'laughed', 'laughs', 'laughing',
  'chuckled', 'chuckles', 'chuckling',
  'giggled', 'giggles', 'giggling',
  'smiled', 'smiles', 'smiling',
  'grinned', 'grins', 'grinning',
  'mused', 'muses', 'musing',
  'reflected', 'reflects', 'reflecting',
  'thought', 'thinks', 'thinking',
  'wondered', 'wonders', 'wondering',
  'blurted', 'blurts', 'blurting',
  'stammered', 'stammers', 'stammering',
  'stuttered', 'stutters', 'stuttering',
  'faltered', 'falters', 'faltering',
  'hesitated', 'hesitates', 'hesitating',
  'pleaded', 'pleads', 'pleading',
  'begged', 'begs', 'begging',
  'implored', 'implores', 'imploring',
  'urged', 'urges', 'urging',
  'entreated', 'entreats', 'entreating',
  'warned', 'warns', 'warning',
  'cautioned', 'cautions', 'cautioning',
  'advised', 'advises', 'advising',
  'reminded', 'reminds', 'reminding',
  'promised', 'promises', 'promising',
  'swore', 'swears', 'swearing',
  'vowed', 'vows', 'vowing',
  'assured', 'assures', 'assuring',
  'ventured', 'ventures', 'venturing',
  'hazarded', 'hazards', 'hazarding',
  'offered', 'offers', 'offering',
  'volunteered', 'volunteers', 'volunteering',
  'drawled', 'drawls', 'drawling',
  'purred', 'purrs', 'purring',
  'chirped', 'chirps', 'chirping',
  'piped', 'pipes', 'piping',
  'sang', 'sings', 'singing',
  'chanted', 'chants', 'chanting',
  'recited', 'recites', 'reciting',
  'read', 'reads', 'reading',
  'spoke', 'speaks', 'speaking',
  'talked', 'talks', 'talking',
  'told', 'tells', 'telling',
  'informed', 'informs', 'informing',
  'addressed', 'addresses', 'addressing',
  'greeted', 'greets', 'greeting',
  'thanked', 'thanks', 'thanking',
  'corrected', 'corrects', 'correcting',
  'contradicted', 'contradicts', 'contradicting',
  'confirmed', 'confirms', 'confirming',
  'denied', 'denies', 'denying',
  'refused', 'refuses', 'refusing',
  'scolded', 'scolds', 'scolding',
  'chided', 'chides', 'chiding',
  'reproached', 'reproaches', 'reproaching',
  'reproved', 'reproves', 'reproving',
  'complained', 'complains', 'complaining',
  'grumbled', 'grumbles', 'grumbling',
  'whined', 'whines', 'whining',
  'whimpered', 'whimpers', 'whimpering',
  'wailed', 'wails', 'wailing',
  'wept', 'weeps', 'weeping',
  'snorted', 'snorts', 'snorting',
  'scoffed', 'scoffs', 'scoffing',
  'sneered', 'sneers', 'sneering',
  'jeered', 'jeers', 'jeering',
  'mocked', 'mocks', 'mocking',
  'taunted', 'taunts', 'taunting',
  'teased', 'teases', 'teasing',
  'joked', 'jokes', 'joking',
  'quipped', 'quips', 'quipping',
  'chimed', 'chimes', 'chiming',
  'pursued', 'pursues', 'pursuing',
  'proceeded', 'proceeds', 'proceeding',
  'amended', 'amends',
  'boasted', 'boasts',
  'bragged', 'brags',
  'cheered', 'cheers',
  'coaxed', 'coaxes',
  'commanded', 'commands',
  'conceded', 'concedes',
  'corrected', 'corrects',
  'coughed', 'coughs',
  'croaked', 'croaks',
  'crowed', 'crows',
  'cursed', 'curses',
  'decided', 'decides',
  'directed', 'directs',
  'encouraged', 'encourages',
  'expostulated', 'expostulates',
  'fretted', 'frets',
  'huffed', 'huffs',
  'instructed', 'instructs',
  'intoned', 'intones',
  'lamented', 'laments',
  'lectured', 'lectures',
  'lisped', 'lisps',
  'maintained', 'maintains',
  'marveled', 'marvelled',
  'ordered', 'orders',
  'praised', 'praises',
  'prayed', 'prays',
  'preached', 'preaches',
  'pronounced', 'pronounces',
  'quavered', 'quavers',
  'raged', 'rages',
  'raved', 'raves',
  'reasoned', 'reasons',
  'reassured', 'reassures',
  'reported', 'reports',
  'requested', 'requests',
  'simpered', 'simpers',
  'soliloquized', 'soliloquised',
  'soothed', 'soothes',
  'spat', 'spits',
  'sputtered', 'sputters',
  'squawked', 'squawks',
  'squeaked', 'squeaks',
  'squealed', 'squeals',
  'stormed', 'storms',
  'submitted', 'submits',
  'taunted', 'taunts',
  'testified', 'testifies',
  'threatened', 'threatens',
  'trilled', 'trills',
  'uttered', 'utters',
  'vociferated', 'vociferates',
  'volunteered', 'volunteers',
  'wheezed', 'wheezes',
  'whooped', 'whoops',
  'yawned', 'yawns',
  'yelped', 'yelps',
]);

/**
 * Multi-word phrasal speech verbs: map from verb head to allowed following particle(s).
 */
export const PHRASAL_SPEECH_VERBS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['went', new Set(['on'])],
  ['goes', new Set(['on'])],
  ['broke', new Set(['in', 'out'])],
  ['breaks', new Set(['in', 'out'])],
  ['put', new Set(['in'])],
  ['puts', new Set(['in'])],
  ['cut', new Set(['in'])],
  ['cuts', new Set(['in'])],
  ['burst', new Set(['out'])],
  ['bursts', new Set(['out'])],
  ['chimed', new Set(['in'])],
  ['chimes', new Set(['in'])],
  ['spoke', new Set(['up', 'out'])],
  ['speaks', new Set(['up', 'out'])],
  ['called', new Set(['out'])],
  ['calls', new Set(['out'])],
  ['cried', new Set(['out'])],
  ['cries', new Set(['out'])],
  ['blurted', new Set(['out'])],
  ['blurts', new Set(['out'])],
]);

/**
 * Transitive speech verbs whose direct object immediately following the verb is the addressee
 * (e.g. "Clara told Julian", "Clara asked Julian").
 */
export const ADDRESSEE_SPEECH_VERBS: ReadonlySet<string> = new Set([
  'told', 'tells', 'telling',
  'asked', 'asks', 'asking',
  'answered', 'answers', 'answering',
  'assured', 'assures', 'assuring',
  'informed', 'informs', 'informing',
  'warned', 'warns', 'warning',
  'reminded', 'reminds', 'reminding',
  'advised', 'advises', 'advising',
  'begged', 'begs', 'begging',
  'implored', 'implores', 'imploring',
  'urged', 'urges', 'urging',
  'entreated', 'entreats', 'entreating',
  'interrupted', 'interrupts', 'interrupting',
  'addressed', 'addresses', 'addressing',
  'called', 'calls', 'calling',
  'corrected', 'corrects', 'correcting',
  'contradicted', 'contradicts', 'contradicting',
  'promised', 'promises', 'promising',
  'thanked', 'thanks', 'thanking',
  'greeted', 'greets', 'greeting',
  'reproached', 'reproaches', 'reproaching',
  'scolded', 'scolds', 'scolding',
  'chided', 'chides', 'chiding',
  'teased', 'teases', 'teasing',
  'reassured', 'reassures', 'reassuring',
  'commanded', 'commands', 'commanding',
  'ordered', 'orders', 'ordering',
  'instructed', 'instructs', 'instructing',
  'directed', 'directs', 'directing',
  'encouraged', 'encourages', 'encouraging',
  'coaxed', 'coaxes', 'coaxing',
  'soothed', 'soothes', 'soothing',
]);

/**
 * Prepositions indicating that a following noun phrase is an object/addressee/modifier
 * rather than the grammatical subject of a dialogue tag.
 */
export const PREPOSITIONS_BLOCKING_SUBJECT: ReadonlySet<string> = new Set([
  'to', 'at', 'toward', 'towards', 'with', 'of', 'from', 'for', 'about', 'by',
  'on', 'in', 'into', 'upon', 'beside', 'behind', 'before', 'after', 'between',
  'near', 'against', 'over', 'under', 'like', 'than', 'without', 'around', 'through',
]);

/**
 * Prepositions that introduce an addressee after a speech or gaze verb ("said to X", "turned to X").
 */
export const ADDRESSEE_PREPOSITIONS: ReadonlySet<string> = new Set([
  'to', 'at', 'toward', 'towards',
]);

/**
 * Non-speech action/gaze verbs and nouns that license a following addressee preposition
 * ("turned to X", "looked at X", "with a nod to X").
 */
export const ADDRESSEE_ACTION_VERBS: ReadonlySet<string> = new Set([
  'turned', 'turns', 'turning',
  'looked', 'looks', 'looking', 'look',
  'glanced', 'glances', 'glancing', 'glance',
  'stared', 'stares', 'staring', 'stare',
  'gazed', 'gazes', 'gazing', 'gaze',
  'smiled', 'smiles', 'smiling', 'smile',
  'nodded', 'nods', 'nodding', 'nod',
  'bowed', 'bows', 'bowing', 'bow',
  'beckoned', 'beckons', 'beckoning',
  'pointed', 'points', 'pointing',
  'gestured', 'gestures', 'gesturing', 'gesture',
  'motioned', 'motions', 'motioning',
  'appealed', 'appeals', 'appealing', 'appeal',
  'listened', 'listens', 'listening',
  'leaned', 'leans', 'leaning',
  'bent', 'bends', 'bending',
  'faced', 'faces', 'facing',
  'frowned', 'frowns', 'frowning',
  'winked', 'winks', 'winking', 'wink',
  'waved', 'waves', 'waving', 'wave',
  'signaled', 'signalled', 'signals', 'signaling',
  'addressed', 'addresses', 'addressing',
  'spoke', 'spoken', 'speaking',
  'word', 'words', 'remark', 'reply', 'answer', 'question', 'whisper', 'call', 'cry', 'shout',
]);

/**
 * Motion and spatial words that indicate a following `to`/`at`/`toward` introduces a place
 * or destination rather than a conversational addressee ("returned to <Place>", "arrived at <Place>").
 */
export const MOTION_SPATIAL_WORDS: ReadonlySet<string> = new Set([
  'went', 'go', 'going', 'gone',
  'came', 'come', 'coming',
  'walked', 'walk', 'walking',
  'ran', 'run', 'running',
  'drove', 'drive', 'driving', 'driven',
  'rode', 'ride', 'riding', 'ridden',
  'arrived', 'arrive', 'arriving',
  'stayed', 'stay', 'staying',
  'lived', 'live', 'living',
  'travelled', 'traveled', 'travel', 'travelling', 'traveling',
  'moved', 'move', 'moving',
  'hurried', 'hurry', 'hurrying',
  'rushed', 'rush', 'rushing',
  'marched', 'march', 'marching',
  'headed', 'head', 'heading',
  'carried', 'carry', 'carrying',
  'brought', 'bring', 'bringing',
  'bound', 'back', 'home', 'down', 'up', 'out', 'away', 'off',
]);

/**
 * Speech verbs that explicitly mark a reply to the previous speaker
 * (e.g. `"Yes," replied Clara`, `"No," answered Julian`).
 */
export const REPLY_SPEECH_VERBS: ReadonlySet<string> = new Set([
  'replied', 'replies', 'replying',
  'answered', 'answers', 'answering',
  'responded', 'responds', 'responding',
  'returned', 'returns', 'returning',
  'retorted', 'retorts', 'retorting',
  'rejoined', 'rejoins', 'rejoining',
]);

/**
 * Speech verbs (single-word and phrasal) that explicitly mark continuation by the previous speaker
 * (e.g. `"And another thing," he added`, `"Well," she went on`).
 */
export const CONTINUATION_SPEECH_VERBS: ReadonlySet<string> = new Set([
  'added', 'adds', 'adding',
  'continued', 'continues', 'continuing',
  'resumed', 'resumes', 'resuming',
  'pursued', 'pursues', 'pursuing',
  'persisted', 'persists', 'persisting',
  'repeated', 'repeats', 'repeating',
  'concluded', 'concludes', 'concluding',
  'finished', 'finishes', 'finishing',
  'went on', 'goes on',
]);

/**
 * Generic lead-in words that commonly precede a vocative inside a quotation
 * (e.g. "Oh, Clara,", "My dear Julian,", "Well, Miss Vance,").
 */
export const VOCATIVE_LEAD_INS: ReadonlySet<string> = new Set([
  'oh', 'ah', 'well', 'yes', 'no', 'nay', 'aye', 'now', 'come', 'look', 'listen',
  'wait', 'please', 'why', 'so', 'and', 'but', 'then', 'indeed', 'really', 'surely',
  'my', 'dear', 'dearest', 'good', 'poor', 'old', 'little', 'sweet', 'young', 'fair',
  'hello', 'hallo', 'hullo', 'goodbye', 'farewell', 'pardon', 'excuse', 'thank', 'thanks',
]);

/**
 * Generic English role nouns that reliably indicate male or female gender.
 */
export const MALE_ROLE_NOUNS: ReadonlySet<string> = new Set([
  'man', 'boy', 'gentleman', 'fellow', 'father', 'brother', 'uncle', 'grandfather',
  'husband', 'son', 'nephew', 'king', 'prince', 'duke', 'count', 'baron', 'earl',
  'lord', 'squire', 'baronet', 'knight', 'emperor', 'butler', 'footman', 'valet',
  'landlord', 'host', 'monk', 'priest', 'clergyman', 'vicar', 'parson', 'rector',
  'curate', 'abbot', 'bishop', 'archbishop', 'cardinal', 'pope', 'waiter', 'actor',
  'headmaster', 'master', 'coachman', 'policeman', 'watchman', 'sailor', 'soldier',
  'youth', 'groom', 'lad',
]);

export const FEMALE_ROLE_NOUNS: ReadonlySet<string> = new Set([
  'woman', 'girl', 'lady', 'mother', 'sister', 'aunt', 'grandmother', 'wife',
  'daughter', 'niece', 'queen', 'princess', 'duchess', 'countess', 'baroness',
  'empress', 'maid', 'housekeeper', 'governess', 'nurse', 'matron', 'landlady',
  'hostess', 'nun', 'actress', 'mistress', 'widow', 'lass', 'maiden', 'bride',
]);

/**
 * Generic English given names with clear conventional gender (all lowercase).
 * Derived from the standard English diminutive groups above plus common English given names.
 */
export const MALE_GIVEN_NAMES: ReadonlySet<string> = new Set([
  'abraham', 'abe', 'adam', 'alan', 'allan', 'albert', 'al', 'alexander', 'alec', 'xander',
  'alfred', 'alf', 'alfie', 'andrew', 'andy', 'drew', 'anthony', 'tony', 'archibald', 'archie',
  'arthur', 'art', 'artie', 'augustus', 'gus', 'benjamin', 'ben', 'benny', 'benji', 'bernard',
  'bernie', 'brian', 'bruce', 'carl', 'charles', 'charley', 'chuck', 'chas', 'christopher', 'kit',
  'clarence', 'claude', 'clifford', 'colin', 'conrad', 'cyril', 'daniel', 'dan', 'danny',
  'david', 'dave', 'davey', 'davy', 'dennis', 'derek', 'donald', 'douglas', 'duncan',
  'edgar', 'edmund', 'ed', 'eddie', 'ned', 'edward', 'eddy', 'ted', 'teddy', 'edwin',
  'elias', 'elijah', 'elliot', 'eric', 'ernest', 'eugene', 'gene', 'felix', 'ferdinand',
  'francis', 'frank', 'frederick', 'fred', 'freddy', 'fritz', 'gabriel', 'gabe',
  'geoffrey', 'jeffrey', 'geoff', 'jeff', 'george', 'geordie', 'gerald', 'gideon', 'gilbert', 'gil',
  'gordon', 'graham', 'gregory', 'greg', 'guy', 'harold', 'hal', 'harry', 'hector',
  'henry', 'hank', 'herbert', 'herb', 'herman', 'horace', 'horry', 'howard', 'hugh', 'hughie',
  'humphrey', 'humph', 'ian', 'isaac', 'ivan', 'jack', 'jacob', 'jake', 'james', 'jim', 'jimmy',
  'jimmie', 'jamie', 'jem', 'jasper', 'jeremiah', 'jerry', 'jerome', 'john', 'johnny', 'johnnie',
  'jock', 'jonathan', 'jon', 'jonny', 'joseph', 'joe', 'joey', 'joshua', 'josh', 'julian', 'julius',
  'keith', 'kenneth', 'ken', 'kenny', 'kevin', 'lance', 'lawrence', 'laurence', 'larry',
  'leo', 'leon', 'leonard', 'len', 'lenny', 'leopold', 'leslie', 'lester', 'lewis', 'liam',
  'lionel', 'lloyd', 'louis', 'louie', 'lucas', 'luke', 'malcolm', 'marcus', 'mark', 'martin',
  'matthew', 'matt', 'maurice', 'morris', 'maury', 'max', 'maxwell', 'michael', 'mike', 'mick',
  'mickey', 'miles', 'milton', 'morgan', 'moses', 'nathan', 'nathaniel', 'nate', 'nat', 'neil',
  'neville', 'nicholas', 'nick', 'nicky', 'nigel', 'noah', 'noel', 'norman', 'oliver', 'ollie',
  'noll', 'oscar', 'oswald', 'otto', 'owen', 'patrick', 'paddy', 'paul', 'percy', 'peter', 'pete',
  'philip', 'phillip', 'phil', 'pip', 'quentin', 'ralph', 'raymond', 'ray', 'reginald', 'reg',
  'reggie', 'reuben', 'richard', 'dick', 'dickie', 'rick', 'ricky', 'rich', 'richie',
  'robert', 'rob', 'robbie', 'bob', 'bobby', 'roderick', 'rod', 'roddy', 'rodney', 'roger',
  'roland', 'ronald', 'ron', 'ronnie', 'roy', 'rupert', 'russell', 'samuel', 'sam', 'sammy',
  'saul', 'sebastian', 'seb', 'seth', 'sidney', 'simon', 'solomon', 'stanley', 'stephen',
  'steven', 'steve', 'stevie', 'stewart', 'stuart', 'sylvester', 'theodore', 'theo', 'thomas',
  'tom', 'tommy', 'timothy', 'tim', 'timmy', 'tobias', 'toby', 'trevor', 'victor', 'vincent',
  'vince', 'vinny', 'walter', 'walt', 'wally', 'warren', 'wayne', 'wilfred', 'william', 'will',
  'willy', 'bill', 'billy', 'winston', 'zachary', 'zach', 'zack',
]);

export const FEMALE_GIVEN_NAMES: ReadonlySet<string> = new Set([
  'abigail', 'abby', 'abbie', 'gail', 'ada', 'adelaide', 'adele', 'agatha', 'aggie', 'agnes',
  'nessie', 'aileen', 'alexandra', 'lexi', 'sandra', 'alice', 'allie', 'ally', 'alicia', 'alma',
  'amanda', 'mandy', 'amelia', 'amy', 'millie', 'milly', 'angela', 'angelica', 'anita',
  'ann', 'anna', 'anne', 'annie', 'nancy', 'nan', 'nanny', 'nanette', 'annette', 'antonia',
  'audrey', 'augusta', 'aurora', 'barbara', 'barb', 'barbie', 'babs', 'beatrice', 'bea', 'trixie',
  'trish', 'belinda', 'bella', 'belle', 'bertha', 'bess', 'bessie', 'beth', 'betsy', 'betty',
  'blanche', 'bonnie', 'brenda', 'bridget', 'biddy', 'bridie', 'camilla', 'camille', 'caroline',
  'carol', 'carrie', 'caddy', 'lina', 'catherine', 'katherine', 'katharine', 'kate', 'katie',
  'kathy', 'kitty', 'cathy', 'cat', 'kay', 'kit', 'cecilia', 'cecelia', 'cissy', 'sissy', 'celia', 'charlotte',
  'lottie', 'lotta', 'chloe', 'christina', 'christine', 'chrissie', 'tina', 'clara', 'claire',
  'clare', 'clarissa', 'claudia', 'constance', 'connie', 'cora', 'cordelia', 'cornelia', 'cynthia',
  'daisy', 'daphne', 'deborah', 'deb', 'debbie', 'delia', 'diana', 'diane', 'dinah', 'dolores',
  'donna', 'dora', 'doris', 'dorothea', 'dorothy', 'dot', 'dotty', 'dolly', 'edith', 'edna',
  'eileen', 'elaine', 'eleanor', 'elinor', 'elena', 'ellie', 'ella', 'ellen', 'eliza', 'elizabeth',
  'liz', 'lizzy', 'lizzie', 'libby', 'liza', 'eloise', 'elsie', 'emily', 'em', 'emmy', 'emma',
  'enid', 'estelle', 'esther', 'essie', 'ethel', 'eugenia', 'eunice', 'eva', 'eve', 'evelyn',
  'evie', 'faith', 'fanny', 'fannie', 'fiona', 'flora', 'florence', 'flo', 'flossie', 'florie',
  'frances', 'fran', 'freda', 'frieda', 'genevieve', 'georgiana', 'georgina', 'gina', 'geraldine',
  'gertrude', 'gertie', 'trudy', 'gladys', 'gloria', 'grace', 'greta', 'gwendolen', 'gwendolyn',
  'hannah', 'harriet', 'hattie', 'hatty', 'hazel', 'heather', 'helen', 'helena', 'nell', 'nellie',
  'nelly', 'lena', 'henrietta', 'hetty', 'ettie', 'netta', 'hester', 'hilda', 'honoria', 'hope',
  'hortense', 'ida', 'imogen', 'inez', 'ingrid', 'irene', 'iris', 'irma', 'isabel', 'isabella',
  'isabelle', 'izzy', 'ivy', 'jacqueline', 'jane', 'janet', 'janice', 'janey', 'jean', 'jeanne',
  'jennifer', 'jen', 'jenny', 'jennie', 'jessica', 'jess', 'jessie', 'jill', 'joan', 'joanna',
  'johanna', 'jocelyn', 'josephine', 'josie', 'joy', 'joyce', 'judith', 'judy', 'jude', 'julia',
  'juliana', 'julie', 'juliet', 'june', 'karen', 'kathleen', 'laura', 'laurel', 'lavinia',
  'leah', 'lenore', 'leona', 'leonora', 'leslie', 'letitia', 'lillian', 'lilian', 'lily', 'lilly', 'lil',
  'linda', 'lisa', 'lois', 'lola', 'loretta', 'lorna', 'louisa', 'louise', 'lulu', 'lucia',
  'lucille', 'lucinda', 'lucy', 'lu', 'lydia', 'lyddy', 'mabel', 'madeline', 'magdalene', 'maddy',
  'maddie', 'madge', 'mae', 'maggie', 'maisie', 'mamie', 'marcia', 'margaret', 'marge', 'margie',
  'margot', 'marguerite', 'maria', 'marian', 'marianne', 'marie', 'marilyn', 'marion', 'marjorie',
  'martha', 'mary', 'matilda', 'tilly', 'mattie', 'maud', 'maude', 'maureen', 'mavis', 'may',
  'meg', 'megan', 'melanie', 'melinda', 'melissa', 'mercedes', 'mercy', 'mildred', 'millicent',
  'mina', 'minerva', 'minnie', 'miranda', 'miriam', 'molly', 'mona', 'monica', 'muriel', 'myrtle',
  'nadia', 'nadine', 'naomi', 'natalie', 'natasha', 'nina', 'nora', 'norah', 'norma', 'octavia',
  'olga', 'olive', 'olivia', 'ophelia', 'pamela', 'pansy', 'patricia', 'patty', 'patsy', 'paula',
  'pauline', 'pearl', 'peggy', 'peg', 'penelope', 'penny', 'phebe', 'philippa', 'phoebe',
  'phyllis', 'polly', 'portia', 'priscilla', 'prissy', 'cilla', 'prudence', 'rachel', 'rae',
  'rebecca', 'becky', 'becca', 'regina', 'renee', 'rhoda', 'rita', 'roberta', 'rosa', 'rosalie',
  'rosalind', 'rosamond', 'rose', 'rosemary', 'rosie', 'rowena', 'roxana', 'ruby', 'ruth',
  'sabina', 'sadie', 'sally', 'salome', 'samantha', 'sara', 'sarah', 'selina', 'serena', 'sharon',
  'sheila', 'shirley', 'sibyl', 'silvia', 'simone', 'sonia', 'sophia', 'sophie', 'stella',
  'stephanie', 'sue', 'sukey', 'susan', 'susanna', 'susannah', 'susie', 'suzy', 'sybil', 'sylvia',
  'tabitha', 'tamara', 'teresa', 'theresa', 'tess', 'tessie', 'thelma', 'theodora', 'tiffany',
  'ursula', 'valerie', 'vanessa', 'vera', 'veronica', 'victoria', 'vicky', 'viola', 'violet',
  'virginia', 'ginny', 'ginger', 'vivian', 'vivien', 'wanda', 'wendy', 'wilhelmina', 'winifred',
  'winnie', 'yolanda', 'yvonne', 'zelda', 'zoe',
]);

/**
 * Known given names that collide with STOPWORDS, FUNCTION_STOPWORDS, or NON_PERSON_SUFFIXES
 * and therefore require causal person context (prior candidate mention, adjacent speech verb,
 * vocative, honorific, or full-name pair) rather than unconditional stopword rejection.
 */
export const AMBIGUOUS_GIVEN_NAMES: ReadonlySet<string> = new Set([
  'art', 'bill', 'eve', 'florence', 'grace', 'humph', 'june', 'may', 'mercy', 'rich', 'will',
]);

export function inferGenderFromNameWords(
  titleGroup: TitleGroup | null,
  given: string | null,
  singleWord: string | null,
  rolePhrase: string | null,
): InferredGender {
  const fromTitle = genderFromTitleGroup(titleGroup);
  if (fromTitle !== 'unknown') return fromTitle;

  if (given !== null) {
    if (MALE_GIVEN_NAMES.has(given) && !FEMALE_GIVEN_NAMES.has(given)) return 'male';
    if (FEMALE_GIVEN_NAMES.has(given) && !MALE_GIVEN_NAMES.has(given)) return 'female';
  }

  if (singleWord !== null) {
    if (MALE_GIVEN_NAMES.has(singleWord) && !FEMALE_GIVEN_NAMES.has(singleWord)) return 'male';
    if (FEMALE_GIVEN_NAMES.has(singleWord) && !MALE_GIVEN_NAMES.has(singleWord)) return 'female';
  }

  if (rolePhrase !== null) {
    const parts = rolePhrase.split(' ');
    const head = parts[parts.length - 1] ?? '';
    if (MALE_ROLE_NOUNS.has(head)) return 'male';
    if (FEMALE_ROLE_NOUNS.has(head)) return 'female';
  }

  return 'unknown';
}

