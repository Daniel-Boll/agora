import type { CourseDraft } from './briefs.ts'

type Draft = CourseDraft['concepts'][number]

const key = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll('+', ' plus ')
    .replaceAll('#', ' sharp ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '') || 'topic'

const LEAD_IN =
  /^(?:(?:hi|hello|hey|please|ok|okay|socrates)\b[\s,.!]*)*(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:(?:i(?:'d| would) (?:like|love)|i want|i need|help me|let'?s)\s+(?:to\s+)?)?(?:teach me|tutor me (?:on|in)|quiz me on|drill me on|(?:to\s+)?(?:learn|study|understand|master|explore)|explain|tell me about|what (?:is|are)|how (?:do|does)|about)?\s*(?:about\s+|how\s+|the basics of\s+|an introduction to\s+)?/i
const TAIL = /\s*(?:from (?:first principles|scratch|the (?:ground up|beginning))|step by step|in depth|to me|please|for beginners|works?)\s*$/i

/** The subject inside a request such as "Teach me compilers from scratch, please". */
export function topicOf(request: string): string {
  let topic = (request.split(/[\n.!?](?:\s|$)/)[0] ?? '').trim().replace(LEAD_IN, '')
  for (let before = ''; before !== topic; ) {
    before = topic
    topic = topic.replace(TAIL, '').replace(/[\s,;:]+$/, '')
  }
  topic = topic.slice(0, 60).trim() || request.trim().slice(0, 60)
  return topic.charAt(0).toUpperCase() + topic.slice(1)
}

/**
 * A fixed course for a topic, made without a model. A few subjects have a real outline. Any other topic gets the
 * four questions worth asking about every subject, which is a place to start and no more than that.
 */
export function outlineCourse(request: string, size: 'course' | 'explore' = 'course'): CourseDraft {
  const topic = topicOf(request)
  const full = /\bcompilers?\b/i.test(topic) ? COMPILERS : genericCourse(topic)
  if (size === 'course') return full
  const concepts = full.concepts.slice(0, 2)
  const keys = new Set(concepts.map((c) => c.key))
  return { ...full, concepts, edges: full.edges.filter((e) => keys.has(e.src) && keys.has(e.dst)) }
}

function genericCourse(topic: string): CourseDraft {
  const concepts: Draft[] = [
    {
      key: 'purpose',
      title: `What ${topic} is for`,
      aliases: [],
      definition: `The problem that ${topic} answers, and what is lost without it.`,
      objective: {
        verb: 'explain',
        object: `the problem ${topic} answers`,
        boundary: `This says why ${topic} exists. It does not say how it works.`,
      },
      band: 'easy',
      recall: {
        prompt: `What problem does ${topic} answer, and what goes wrong without it?`,
        identify: 'Names one concrete problem, question or need that it addresses.',
        mechanism: 'Says why the problem stays hard, slow or unsolved without it, because something specific is missing.',
        goodAnswer: 'It addresses a concrete need: people had a specific question they could not answer reliably. Without it the problem stays unsolved, because the missing step has to be guessed each time.',
        nearMiss: 'It is important and many people use it.',
      },
      tasks: [
        {
          key: 'spot-the-need',
          title: 'Find the need in a new case',
          kind: 'application',
          band: 'easy',
          prompt: `Describe one real situation of your own where ${topic} helps. What exactly would fail there without it?`,
          criteria: [
            'Describes one specific situation, for example with a named person, object or task.',
            'Says what would fail in that situation without it, and why.',
          ],
          goodAnswer: 'Suppose a team has one specific task to finish, for example a report due on Friday. Without it they would fail, because the missing step has to be guessed and the result cannot be checked.',
          nearMiss: 'It helps in every situation.',
        },
      ],
      misconceptions: [
        {
          code: 'PURPOSE_ALWAYS_USEFUL',
          statement: `${topic} helps with every problem.`,
          critical: false,
          temptingAnswer: 'It is always useful, so you should always use it.',
          discriminatingFollowUp: 'Name a problem where it would add nothing. What is different about that problem?',
        },
      ],
      remediation: 'Take one situation you know well. Say what you would do without it, and where that gets stuck.',
    },
    {
      key: 'parts',
      title: `The core parts of ${topic}`,
      aliases: [],
      definition: `The few ideas that everything else in ${topic} is built from, and how they depend on each other.`,
      objective: {
        verb: 'identify',
        object: `the core ideas of ${topic} and how they depend on each other`,
        boundary: 'A list of parts does not yet explain how they act together.',
      },
      band: 'intermediate',
      recall: {
        prompt: `Which two or three ideas does the rest of ${topic} depend on, and how are they connected?`,
        identify: 'Names at least two separate core ideas or parts.',
        mechanism: 'Says how one part depends on, limits or feeds another.',
        goodAnswer: 'The first part defines the basic objects. The second idea is a rule that combines those objects, so it depends on the first: change the objects and the rule gives another result.',
        nearMiss: 'It has many parts and they are all connected.',
      },
      tasks: [
        {
          key: 'remove-a-part',
          title: 'Remove one part',
          kind: 'application',
          band: 'intermediate',
          prompt: `Remove one core part of ${topic}. What can you still do, and what stops working?`,
          criteria: [
            'Names one part to remove and says what still works.',
            'Says what stops working, and which dependency causes it.',
          ],
          goodAnswer: 'If I remove the combining rule, I can still name and describe the objects. I can no longer predict a result, because every prediction depends on that rule.',
          nearMiss: 'Nothing works any more.',
        },
      ],
      misconceptions: [
        {
          code: 'PARTS_ARE_A_LIST',
          statement: `Knowing the names of the parts is the same as understanding ${topic}.`,
          critical: false,
          temptingAnswer: 'I can list them all, so I understand it.',
          discriminatingFollowUp: 'Pick two parts. If the first one changed, what would have to change in the second?',
        },
      ],
      remediation: 'Draw two parts and one arrow between them. Say in one sentence what the arrow carries.',
    },
    {
      key: 'mechanism',
      title: `How ${topic} works step by step`,
      aliases: [],
      definition: `One complete pass through ${topic}, from a starting point to a result, with a reason for each step.`,
      objective: {
        verb: 'trace',
        object: `one small case of ${topic} from start to result`,
        boundary: 'A traced case shows how it works there. It does not prove that every case works the same way.',
      },
      band: 'intermediate',
      recall: {
        prompt: `Walk through the smallest complete case of ${topic}. What happens first, what follows, and why?`,
        identify: 'Gives a starting point, at least one step, and a result, in order.',
        mechanism: 'Gives the reason why one step has to come before the next.',
        goodAnswer: 'Start with the smallest input. First apply the basic rule to it, then use that output in the next step, and finally read the result. The order matters, because the second step needs the output of the first.',
        nearMiss: 'You follow the steps and get the answer.',
      },
      tasks: [
        {
          key: 'trace-a-case',
          title: 'Trace a small case',
          kind: 'application',
          band: 'intermediate',
          prompt: `Choose a small concrete example of ${topic} with real values or names. Show each step and what it produces.`,
          criteria: [
            'Uses one concrete example with actual values, names or objects.',
            'Shows what each step produces and how the next step uses it.',
          ],
          goodAnswer: 'For example, I start with the value 3. The first step doubles it and produces 6. The next step uses that 6 and adds 1, so the result is 7.',
          nearMiss: 'Take any example and it works.',
        },
      ],
      misconceptions: [
        {
          code: 'MECHANISM_ORDER_FREE',
          statement: 'The order of the steps does not matter.',
          critical: true,
          temptingAnswer: 'You can do the steps in any order.',
          discriminatingFollowUp: 'Swap your first two steps. What does the second one now have to work with?',
        },
      ],
      remediation: 'Make the case smaller until you can write every step on one line.',
    },
    {
      key: 'limits',
      title: `Where ${topic} stops working`,
      aliases: [],
      definition: `The assumptions behind ${topic}, and a case where they fail.`,
      objective: {
        verb: 'judge',
        object: `whether ${topic} applies to a new case`,
        boundary: 'A limit is about a broken assumption. A case that is merely difficult is not a limit.',
      },
      band: 'difficult',
      recall: {
        prompt: `Which assumption does ${topic} rely on, and what happens when it does not hold?`,
        identify: 'Names one assumption or condition that it relies on.',
        mechanism: 'Says what goes wrong when the assumption fails, and why.',
        goodAnswer: 'It relies on the assumption that the conditions stay the same during the process. When that assumption fails, the result is wrong even though each step was done correctly, because the later steps use values that are out of date.',
        nearMiss: 'It has some limits, like everything.',
      },
      tasks: [
        {
          key: 'new-case',
          title: 'Judge a new case',
          kind: 'transfer',
          band: 'difficult',
          prompt: `Invent a case where someone would wrongly apply ${topic}. Which assumption is broken, and what should they do instead?`,
          criteria: [
            'Describes a case and names the assumption that is broken in it.',
            'Proposes another approach that does not need that assumption.',
          ],
          goodAnswer: 'Suppose the conditions change while the process runs. The assumption that they stay fixed is broken. Instead they could check the conditions again before each step, an approach that does not need them to stay fixed.',
          nearMiss: 'They should be more careful.',
        },
      ],
      misconceptions: [
        {
          code: 'LIMITS_MEAN_WRONG',
          statement: `One failing case shows that ${topic} is wrong.`,
          critical: false,
          temptingAnswer: 'It failed once, so it cannot be trusted.',
          discriminatingFollowUp: 'Did the method fail, or was it used where its assumption did not hold? How would you tell?',
        },
      ],
      remediation: 'Start from a case that works. Change one condition at a time until it stops working.',
    },
  ]
  return {
    scope: key(topic),
    topicTitle: topic,
    goalTitle: `Understand ${topic} well enough to use it`,
    concepts,
    edges: [
      { src: 'purpose', dst: 'parts', kind: 'soft', rationale: 'Knowing the problem shows which parts are essential.' },
      { src: 'parts', dst: 'mechanism', kind: 'hard', rationale: 'A step cannot be traced without naming what it acts on.' },
      { src: 'mechanism', dst: 'limits', kind: 'hard', rationale: 'A broken assumption only shows up as a step that goes wrong.' },
    ],
  }
}

const COMPILERS: CourseDraft = {
  scope: 'compilers',
  topicTitle: 'Compilers',
  goalTitle: 'Follow a small program through a compiler',
  concepts: [
    {
      key: 'lexing',
      title: 'Lexical analysis',
      aliases: ['Lexing', 'Tokenization', 'Scanning'],
      definition: 'Lexical analysis groups the characters of a program into tokens such as names, numbers and operators.',
      objective: {
        verb: 'split',
        object: 'a line of source code into tokens',
        boundary: 'Lexing finds words. It does not check that the words form a valid sentence.',
      },
      band: 'easy',
      recall: {
        prompt: 'What does a lexer produce from source text, and why does it run before the parser?',
        identify: 'Says that it groups characters into tokens, such as names, numbers and operators.',
        mechanism: 'Says that the parser can then work with whole tokens and ignore spaces, comments and single characters.',
        goodAnswer: 'It groups characters into tokens like names, numbers and operators. The parser then deals with whole tokens and can ignore whitespace and comments, so its grammar stays small.',
        nearMiss: 'It checks that the program is correct.',
      },
      tasks: [
        {
          key: 'tokenize-line',
          title: 'Split a line into tokens',
          kind: 'application',
          band: 'easy',
          prompt: 'A language joins the longest run of characters that forms a token. Split `total=count+1;` into tokens and say what kind each one is. Then say what changes for `x<=10` compared with `x< =10`.',
          criteria: [
            'Lists total, =, count, +, 1 and ; with the names, operators, number and separator told apart.',
            'Says that <= is one token, while the space in < = splits it into two.',
          ],
          goodAnswer: 'total is a name, = is an operator, count is a name, + is an operator, 1 is a number and ; is a separator. In x<=10 the longest match makes <= one token. With the space, < and = are two separate tokens.',
          nearMiss: 'Each character is one token.',
        },
      ],
      misconceptions: [
        {
          code: 'LEXER_CHECKS_GRAMMAR',
          statement: 'The lexer rejects programs with a wrong structure.',
          critical: true,
          temptingAnswer: 'The lexer reports an error for `1 + + )`.',
          discriminatingFollowUp: 'Take `) + 1 (`. Is there any piece in it that is not a valid token?',
        },
      ],
      remediation: 'Write one short line on paper and draw a box around each token. Leave the spaces outside the boxes.',
    },
    {
      key: 'parsing',
      title: 'Syntax analysis',
      aliases: ['Parsing', 'Syntax tree construction'],
      definition: 'Syntax analysis arranges tokens into a tree that shows which parts belong together, following a grammar.',
      objective: {
        verb: 'build',
        object: 'the syntax tree of a small expression',
        boundary: 'A parse tree shows structure. It does not show that names exist or that types fit.',
      },
      band: 'intermediate',
      recall: {
        prompt: 'What does a parser add to a list of tokens, and how does it decide what belongs together?',
        identify: 'Says that it builds a tree that shows how the tokens nest.',
        mechanism: 'Says that grammar rules, with precedence and associativity, decide the grouping.',
        goodAnswer: 'It builds a syntax tree that shows which tokens nest inside which. The grammar rules decide the grouping, including precedence, so multiplication ends up below addition.',
        nearMiss: 'It reads the tokens from left to right.',
      },
      tasks: [
        {
          key: 'precedence-tree',
          title: 'Build a tree by precedence',
          kind: 'application',
          band: 'intermediate',
          prompt: 'Describe the syntax tree for `8 - 3 - 2 * 2`, with the usual precedence and left-to-right subtraction. What is at the root, what are its two children, and what value does the tree give?',
          criteria: [
            'Puts the second subtraction at the root, with 8 - 3 as the left child and 2 * 2 as the right child.',
            'Evaluates the tree to 1 and says that grouping the subtractions to the right would give a different value.',
          ],
          goodAnswer: 'The root is the second subtraction. Its left child is 8 - 3 and its right child is 2 * 2. That evaluates to 5 - 4 = 1. Grouping to the right would give 8 - (3 - 4) = 9, a different value.',
          nearMiss: 'The root is the multiplication because it is done first.',
        },
      ],
      misconceptions: [
        {
          code: 'PRECEDENCE_AT_ROOT',
          statement: 'The operator with the highest precedence is at the root of the tree.',
          critical: true,
          temptingAnswer: 'Multiplication is done first, so it is at the top.',
          discriminatingFollowUp: 'A node can be computed only after its children. Which operator in `1 + 2 * 3` is computed last?',
        },
      ],
      remediation: 'Add every bracket to the expression first. The outermost pair gives you the root.',
    },
    {
      key: 'semantic-analysis',
      title: 'Semantic analysis',
      aliases: ['Type checking', 'Name resolution'],
      definition: 'Semantic analysis links each name to its declaration and checks rules that the grammar cannot express, such as types.',
      objective: {
        verb: 'find',
        object: 'errors that remain in a program with valid syntax',
        boundary: 'It checks what is known before the program runs. It cannot predict every value at run time.',
      },
      band: 'intermediate',
      recall: {
        prompt: 'Which errors can a compiler find only after parsing, and what does it need to find them?',
        identify: 'Names undeclared names, wrong scope or type mismatches.',
        mechanism: 'Says that a symbol table records each declaration and its type, so that every use can be compared with it.',
        goodAnswer: 'Undeclared names and type mismatches. The compiler keeps a symbol table with each declaration, its scope and its type, and compares every use in the tree with that record.',
        nearMiss: 'Missing brackets and semicolons.',
      },
      tasks: [
        {
          key: 'find-the-error',
          title: 'Find the semantic error',
          kind: 'application',
          band: 'intermediate',
          prompt: 'In a typed language someone writes: `{ let n: int = 2 } print(n + 1)`. Every bracket matches. What does semantic analysis report, and how does it know?',
          criteria: [
            'Says that n is not visible in the print call, because its scope ended with the block.',
            'Says that the lookup of n in the symbol table fails, since the entry was removed with the inner scope.',
          ],
          goodAnswer: 'n is undeclared at the print call, because its scope ended at the closing bracket. When the block closes its entries leave the symbol table, so the lookup of n fails.',
          nearMiss: 'Nothing, because the syntax is valid.',
        },
      ],
      misconceptions: [
        {
          code: 'VALID_SYNTAX_IS_VALID',
          statement: 'A program that parses has no more compile errors.',
          critical: true,
          temptingAnswer: 'It parses, so it compiles.',
          discriminatingFollowUp: 'Does `"a" * true` fit the grammar of an expression? What is still wrong with it?',
        },
      ],
      remediation: 'Write down the symbol table line by line: add a row at each declaration, remove rows when a block closes.',
    },
    {
      key: 'code-generation',
      title: 'Code generation',
      aliases: ['Codegen', 'Instruction selection'],
      definition: 'Code generation walks the checked tree and emits instructions that compute the same result on the target machine.',
      objective: {
        verb: 'translate',
        object: 'a small expression tree into stack machine instructions',
        boundary: 'Correct code keeps the meaning of the program. It is not necessarily fast.',
      },
      band: 'difficult',
      recall: {
        prompt: 'How does a compiler turn an expression tree into instructions for a stack machine, and why does the order matter?',
        identify: 'Says that it visits the children first and emits the operator after them.',
        mechanism: 'Says that the operator takes its operands from the stack, so they must already have been pushed.',
        goodAnswer: 'It walks the tree in postorder: emit code for the left child, then the right child, then the operator. The operator pops its operands from the stack, so both must already be pushed.',
        nearMiss: 'It emits the operators first and the numbers later.',
      },
      tasks: [
        {
          key: 'emit-stack-code',
          title: 'Emit stack code',
          kind: 'transfer',
          band: 'difficult',
          prompt: 'A stack machine has `push n`, `sub` and `mul`. `sub` pops the top value b, then a, and pushes a - b. Write the instructions for `(7 - 2) * 3`, and say what is on the stack before `mul`.',
          criteria: [
            'Gives push 7, push 2, sub, push 3, mul in that order.',
            'Says that the stack holds 5 and 3 just before mul.',
          ],
          goodAnswer: 'push 7, push 2, sub, push 3, mul. Just before mul the stack holds 5 with 3 on top, so the result is 15.',
          nearMiss: 'mul, sub, push 7, push 2, push 3.',
        },
      ],
      misconceptions: [
        {
          code: 'CODEGEN_ORDER_FREE',
          statement: 'The two operands can be pushed in either order.',
          critical: true,
          temptingAnswer: 'The order does not matter, because both values are on the stack anyway.',
          discriminatingFollowUp: 'Push 2 and then 7, and run `sub`. Which value do you get?',
        },
      ],
      remediation: 'Draw the stack as a column after each instruction. Check the column just before each operator.',
    },
  ],
  edges: [
    { src: 'lexing', dst: 'parsing', kind: 'hard', rationale: 'A grammar is written over tokens, so a tree has nothing to group without them.' },
    { src: 'parsing', dst: 'semantic-analysis', kind: 'hard', rationale: 'Scopes and types are checked by walking the tree.' },
    { src: 'parsing', dst: 'code-generation', kind: 'hard', rationale: 'Instructions are emitted by visiting the tree in order.' },
    { src: 'semantic-analysis', dst: 'code-generation', kind: 'soft', rationale: 'Types decide which instruction is the right one.' },
  ],
}
