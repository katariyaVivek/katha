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
  ['arthur', 'art', 'artie'],
  ['augustus', 'gus'],
  ['barbara', 'barb', 'barbie', 'babs'],
  ['beatrice', 'bea', 'trixie', 'trish'],
  ['benjamin', 'ben', 'benny', 'benji'],
  ['bernard', 'bernie'],
  ['bridget', 'biddy', 'bridie'],
  ['caroline', 'carol', 'carrie', 'caddy', 'lina'],
  ['catherine', 'katherine', 'katharine', 'kate', 'katie', 'kathy', 'kitty', 'cathy', 'cat', 'kay'],
  ['cecilia', 'cecelia', 'cissy', 'celia'],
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
  ['harold', 'hal', 'harry'],
  ['harriet', 'hattie', 'hatty'],
  ['helen', 'helena', 'nell', 'nellie', 'lena'],
  ['henrietta', 'hetty', 'ettie', 'netta'],
  ['henry', 'harry', 'hal', 'hank'],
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
  ['john', 'jack', 'johnny', 'johnnie', 'jock'],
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
  ['margaret', 'maggie', 'meg', 'peggy', 'peg', 'marge', 'margie', 'madge', 'greta', 'rita', 'daisy'],
  ['maria', 'mary', 'molly', 'polly', 'may', 'mae', 'mamie', 'minnie'],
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
 * Common English words that should never be treated as standalone person names.
 * Stored lowercase so they apply uniformly regardless of capitalization.
 */
export const STOPWORDS: ReadonlySet<string> = new Set([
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
  'suddenly', 'presently', 'immediately', 'instantly', 'gradually', 'slowly', 'quickly',
  'finally', 'eventually', 'naturally', 'evidently', 'apparently', 'obviously', 'clearly',
  'fortunately', 'unfortunately', 'strangely', 'curiously', 'happily', 'sadly', 'softly',
  'quietly', 'gently', 'simply', 'merely', 'barely', 'hardly', 'scarcely', 'exactly',
  'precisely', 'especially', 'particularly', 'generally', 'usually', 'mostly', 'partly',
  'altogether', 'entirely', 'completely', 'utterly', 'wholly', 'absolutely', 'perfectly',
  'yes', 'yea', 'aye', 'nay', 'no', 'oh', 'ah', 'aha', 'alas', 'eh', 'er', 'hm', 'hmm',
  'well', 'hello', 'hallo', 'hullo', 'hey', 'hi', 'goodbye', 'farewell', 'please', 'thanks',
  'thank', 'pardon', 'sorry', 'excuse', 'nonsense', 'rubbish', 'bravo', 'hurrah', 'hush',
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
  'high', 'low', 'old', 'new', 'young', 'dear', 'poor', 'rich', 'sweet', 'fine', 'fair',
  'true', 'false', 'right', 'wrong', 'best', 'better', 'worst', 'worse', 'same', 'different',
  'real', 'certain', 'sure', 'clear', 'full', 'empty', 'open', 'closed', 'free', 'ready',
  'able', 'possible', 'impossible', 'necessary', 'important', 'strange', 'curious', 'wonderful',
  'terrible', 'horrible', 'dreadful', 'awful', 'beautiful', 'pretty', 'handsome', 'lovely',
  'happy', 'glad', 'sad', 'sorry', 'angry', 'afraid', 'tired', 'quiet', 'silent', 'dark',
  'bright', 'light', 'heavy', 'warm', 'cold', 'hot', 'cool', 'fresh', 'clean', 'white',
  'black', 'red', 'blue', 'green', 'yellow', 'brown', 'grey', 'gray', 'gold', 'silver',
  'whole', 'entire', 'single', 'double', 'half', 'public', 'private', 'common', 'general',
  'special', 'particular', 'usual', 'ordinary', 'human', 'modern', 'ancient', 'early', 'late',

  // Time, calendar, holidays, structural book words
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september',
  'october', 'november', 'december',
  'spring', 'summer', 'autumn', 'winter',
  'morning', 'afternoon', 'evening', 'night', 'midnight', 'noon', 'dawn', 'dusk', 'twilight',
  'today', 'tomorrow', 'yesterday', 'tonight', 'day', 'days', 'week', 'weeks', 'month',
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
  'people', 'person', 'family', 'friend', 'friends', 'people', 'crowd', 'company', 'party',
  'gentleman', 'gentlemen', 'ladies', 'sir', 'madam', 'ma', 'pa',

  // Nationalities, languages, major countries & cities (standalone)
  'english', 'british', 'american', 'french', 'german', 'italian', 'spanish', 'russian',
  'indian', 'chinese', 'japanese', 'irish', 'scottish', 'welsh', 'dutch', 'swiss', 'austrian',
  'belgian', 'greek', 'roman', 'latin', 'european', 'african', 'asian', 'oriental', 'western',
  'eastern', 'northern', 'southern', 'north', 'south', 'east', 'west',
  'christian', 'catholic', 'protestant', 'jewish', 'muslim', 'hindu', 'buddhist', 'anglican',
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
  'street', 'road', 'lane', 'square', 'park', 'house', 'hall', 'court', 'avenue', 'bridge',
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
  'put', 'made', 'had', 'was', 'were', 'could', 'would', 'should', 'did',
]);

/**
 * Generic human role/title nouns eligible for "the <Role>" character references
 * when capitalized (e.g. "the Captain", "the Duchess") or adjacent to a speech verb.
 */
export const GENERIC_ROLE_NOUNS: ReadonlySet<string> = new Set([
  'captain', 'colonel', 'major', 'general', 'lieutenant', 'sergeant', 'corporal', 'admiral',
  'commander', 'officer', 'soldier', 'sailor', 'inspector', 'detective', 'constable',
  'policeman', 'watchman', 'guard', 'doctor', 'physician', 'surgeon', 'apothecary',
  'professor', 'teacher', 'master', 'mistress', 'governess', 'tutor', 'headmaster', 'scholar',
  'king', 'queen', 'prince', 'princess', 'duke', 'duchess', 'count', 'countess', 'baron',
  'baroness', 'earl', 'lord', 'lady', 'squire', 'baronet', 'knight', 'emperor', 'empress',
  'judge', 'magistrate', 'lawyer', 'solicitor', 'barrister', 'clerk', 'mayor', 'governor',
  'president', 'chief', 'sheriff', 'bailiff', 'beadle', 'sexton',
  'bishop', 'archbishop', 'archdeacon', 'deacon', 'dean', 'canon', 'vicar', 'parson',
  'rector', 'curate', 'pastor', 'priest', 'clergyman', 'minister', 'chaplain', 'monk', 'nun',
  'abbot', 'cardinal', 'pope',
  'butler', 'footman', 'coachman', 'driver', 'maid', 'housekeeper', 'cook', 'servant',
  'gardener', 'porter', 'waiter', 'attendant', 'valet', 'nurse', 'matron', 'landlord',
  'landlady', 'innkeeper', 'host', 'hostess', 'shopkeeper', 'merchant', 'banker', 'baker',
  'butcher', 'tailor', 'shoemaker', 'blacksmith', 'carpenter', 'painter', 'artist', 'poet',
  'writer', 'musician', 'actor', 'actress', 'singer', 'messenger', 'stranger', 'visitor',
  'guest', 'traveller', 'traveler', 'passenger', 'prisoner', 'witness', 'widow', 'orphan',
  'boy', 'girl', 'man', 'woman', 'child', 'baby', 'youth', 'gentleman', 'fellow',
  'father', 'mother', 'brother', 'sister', 'uncle', 'aunt', 'cousin', 'grandfather',
  'grandmother', 'husband', 'wife', 'son', 'daughter', 'nephew', 'niece',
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
