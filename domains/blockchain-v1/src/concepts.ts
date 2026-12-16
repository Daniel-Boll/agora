import { defenseFamily, teachBackFamily } from '@agora/brain-core'
import type { AssessmentContractInput } from '@agora/contracts'
import { distinguishFamily, recallFamily, stageFamily } from './families.ts'

interface CuratedConcept {
  id: string
  slug: string
  aliases: string[]
  contract: AssessmentContractInput
}

const HASH = 'bc-hash-commitments'
const MERKLE = 'bc-merkle-proofs'
const TX = 'bc-tx-auth-utxo'
const POW = 'bc-pow-fork-choice'
const BUILD = 'bc-build-minimal-chain'

const hashBoundary = 'A hash shows that content is unchanged. It does not show that the content is true, secret or written by anyone in particular.'

const hashCommitments: CuratedConcept = {
  id: HASH,
  slug: 'hash-commitments',
  aliases: ['Hash chain', 'Cryptographic hash', 'Tamper evidence', 'Hash commitments'],
  contract: {
    v: 1,
    title: 'Hash commitments and linked blocks',
    definition:
      'A cryptographic hash is a short fixed value that commits to exact content. Storing the previous block\'s hash in each block extends that commitment to all earlier history.',
    objective: {
      verb: 'predict',
      object: 'which checks fail after a stored block is edited, and what must be rewritten to hide it',
      boundary: hashBoundary,
    },
    exclusions: ['Choosing a hash function', 'Length extension and other attacks on hash functions'],
    qualifiers: { hash: 'SHA-256' },
    band: 'easy',
    executable: true,
    recall: {
      objectiveId: `${HASH}:recall`,
      prompt: 'Why does editing an old block in a hash-linked chain get noticed?',
      families: ['recall'],
    },
    families: [
      recallFamily({
        title: 'hash commitments',
        prompt: 'Why does editing an old block in a hash-linked chain get noticed?',
        identify: 'Says that a block\'s hash depends on its exact content, so any edit changes the hash.',
        mechanism: 'Says that the next block stores that hash, so the link breaks unless every later block is rewritten.',
        goodAnswer: 'Any edit gives the block a different hash. The next block still stores the old one, so the link no longer matches, and fixing it changes that block\'s hash too, all the way to the tip.',
        nearMiss: 'Blocks are encrypted, so nobody can change them.',
      }),
      distinguishFamily({
        title: 'Hashing or encryption',
        prompt: 'A friend says a hash is an encrypted copy of a file. What is the difference, and why does it matter when checking a download?',
        distinguish: 'Says that a hash cannot be turned back into the content, unlike an encrypted copy.',
        explain: 'Says that checking means hashing the received file again and comparing the two values in full.',
        goodAnswer: 'Encryption can be undone with a key. A hash cannot be undone. To check the download you hash it yourself and compare all of it.',
        nearMiss: 'They are the same, except that a hash is shorter.',
      }),
      stageFamily({
        id: 'hash-chain-tamper-trace',
        title: 'Trace an edit through a hash chain',
        stageKind: 'hash-chain',
        kind: 'application',
        band: 'intermediate',
        prompt: 'Predict the result of this edit. Which blocks fail a local check now? Which blocks must be relinked and rehashed to make the whole chain consistent again?',
        criteria: {
          'locate-failures': 'Names exactly the blocks whose stored hash or link is wrong after the edit.',
          'rewrite-suffix': 'Names the edited block and every later block as the ones to rewrite.',
        },
        discriminates: ['HC_LOCAL_EDIT_STAYS_LOCAL', 'HC_REHASH_RESTORES_TRUST', 'HC_EVERY_LATER_BLOCK_FAILS'],
        goodAnswer: 'Only the first broken link fails. Everything from the edit to the tip needs rewriting.',
        nearMiss: 'Rehash the edited block and the chain is fine.',
      }),
      stageFamily({
        id: 'commitment-audit',
        title: 'Audit a published commitment',
        stageKind: 'prediction',
        kind: 'transfer',
        band: 'intermediate',
        prompt: 'A prediction was committed as a hash before the event. Which reveal opens it, and what does a correct opening prove?',
        criteria: {
          'full-digest': 'Accepts only the reveal whose complete digest equals the commitment.',
          'commitment-scope': 'Concludes that the message was fixed earlier, and nothing about its truth or author.',
        },
        discriminates: ['HC_HASH_PROVES_TRUTH', 'HC_PREFIX_IS_ENOUGH'],
        goodAnswer: 'Only the reveal with the identical digest opens it. It shows the message was fixed beforehand.',
        nearMiss: 'Two reveals match because their digests start the same way.',
      }),
      defenseFamily({
        title: 'hash commitments',
        objection: 'The data matches its hash, so the data must be correct.',
        goodAnswer: 'The hash only shows the data is what was committed. A false statement has a perfectly good hash too, so the truth of the first version needs separate evidence.',
        nearMiss: 'Yes, a matching hash means the data was verified.',
      }),
      teachBackFamily({
        title: 'hash commitments',
        rule: 'States that a hash commits to exact content, and each block commits to the one before it.',
        why: 'Explains that any change gives a different hash, which breaks the next link and forces every later block to be rewritten.',
        boundary: hashBoundary,
        goodAnswer: 'Uses a small chain with real edits, shows the first broken link and the rewriting that would hide it.',
        nearMiss: 'Says blocks are chained so they cannot change, without saying what would break.',
      }),
    ],
    misconceptions: [
      {
        code: 'HC_LOCAL_EDIT_STAYS_LOCAL',
        statement: 'After an edit, only the edited block needs a new hash.',
        critical: true,
        temptingAnswer: 'Rehash that block and every check passes.',
        discriminatingFollowUp: 'What does the next block still store after you rehash this one?',
      },
      {
        code: 'HC_REHASH_RESTORES_TRUST',
        statement: 'Recomputing hashes after an edit makes the chain as good as before.',
        critical: true,
        temptingAnswer: 'The attacker rehashed it, so no check fails.',
        discriminatingFollowUp: 'Where does the attacker\'s rehashing stop, and what does the block after it still point to?',
      },
      {
        code: 'HC_HASH_PROVES_TRUTH',
        statement: 'A matching hash shows that the content is true.',
        critical: true,
        temptingAnswer: 'It matches, so the prediction was right.',
        discriminatingFollowUp: 'Could someone commit to a false sentence and open it correctly?',
      },
      {
        code: 'HC_PREFIX_IS_ENOUGH',
        statement: 'Comparing the first characters of two hashes is enough.',
        critical: false,
        temptingAnswer: 'Both start the same way, so both match.',
        discriminatingFollowUp: 'How many tries does it take to match three characters by chance?',
      },
      {
        code: 'HC_EVERY_LATER_BLOCK_FAILS',
        statement: 'After an edit, every later block fails its own check.',
        critical: false,
        temptingAnswer: 'All blocks after the edit turn invalid.',
        discriminatingFollowUp: 'Look at the last block alone. Which of its three stored values no longer fits?',
      },
    ],
    remediation: 'Use three blocks. Edit the first and recompute by hand which stored value no longer fits, one block at a time.',
  },
}

const merkleBoundary = 'An inclusion proof shows that a leaf is under a root you already trust. It does not show that the leaf is valid, unspent, or absent from another tree.'

const merkleProofs: CuratedConcept = {
  id: MERKLE,
  slug: 'merkle-proofs',
  aliases: ['Merkle tree', 'Merkle path', 'Inclusion proof', 'Hash tree'],
  contract: {
    v: 1,
    title: 'Merkle inclusion proofs',
    definition:
      'A Merkle tree hashes items in pairs up to one root. The sibling hashes along one path let anyone who trusts the root check that an item is included, without the other items.',
    objective: {
      verb: 'construct',
      object: 'the sibling path that rebuilds a trusted root from one leaf, and use the tree to locate a difference',
      boundary: merkleBoundary,
    },
    exclusions: ['Non-inclusion proofs', 'Sparse and Patricia trees'],
    qualifiers: { tree: 'binary, separate leaf and node prefixes, lone node promoted' },
    band: 'intermediate',
    executable: true,
    recall: {
      objectiveId: `${MERKLE}:recall`,
      prompt: 'How can you check that one item is in a set of a million when you only hold the Merkle root?',
      families: ['recall'],
    },
    families: [
      recallFamily({
        title: 'Merkle proofs',
        prompt: 'How can you check that one item is in a set of a million when you only hold the Merkle root?',
        identify: 'Names the item plus one sibling hash per level, and recomputing the root.',
        mechanism: 'Says that each step hashes the running value with its sibling, so a wrong item or sibling gives a different root.',
        goodAnswer: 'Get about twenty sibling hashes. Hash the item, combine it with each sibling on the correct side, and compare the result to the root. A different item cannot lead to the same root.',
        nearMiss: 'Download all million items and hash them together.',
      }),
      distinguishFamily({
        title: 'Merkle root or a list of hashes',
        prompt: 'You could publish a list of every item\'s hash instead of a Merkle root. What changes for someone who checks a single item, and why?',
        distinguish: 'Says that the list needs every hash, while the tree needs only the root and one path.',
        explain: 'Says that the path grows by one hash each time the number of items doubles.',
        goodAnswer: 'With the list the checker stores a hash per item. With the tree they store one root and receive a short path, because each level halves what is left.',
        nearMiss: 'The tree is more secure because it hashes more times.',
      }),
      stageFamily({
        id: 'merkle-path-assembly',
        title: 'Assemble an inclusion proof',
        stageKind: 'merkle-proof',
        kind: 'application',
        band: 'intermediate',
        prompt: 'Pick the sibling hashes that rebuild the root from this leaf. Put them in order from the leaf up, each on its correct side.',
        criteria: {
          'sibling-selection': 'Picks exactly the sibling at each level, in order from the leaf up.',
          'concatenation-side': 'Puts each sibling on the side that rebuilds the root.',
        },
        requires: [HASH],
        discriminates: ['MP_ORDER_IRRELEVANT', 'MP_NEEDS_EVERY_LEAF'],
        goodAnswer: 'One sibling per level, with the side following from whether the node is a left or right child.',
        nearMiss: 'The right hashes, always added on the right.',
      }),
      stageFamily({
        id: 'merkle-tamper-localization',
        title: 'Locate a difference between two replicas',
        stageKind: 'merkle-proof',
        kind: 'transfer',
        band: 'difficult',
        prompt: 'Two machines hold the same file except for one chunk. Compare as few nodes as you can and find the chunk that differs.',
        criteria: {
          'locates-leaf': 'Names the leaf that differs.',
          'prunes-equal-subtrees': 'Starts at the root and goes down only below nodes that differ.',
        },
        requires: [HASH],
        discriminates: ['MP_NEEDS_EVERY_LEAF'],
        goodAnswer: 'Compare the roots, then one child per level, and follow the half that differs.',
        nearMiss: 'Compare all the leaves from left to right.',
      }),
      defenseFamily({
        title: 'Merkle proofs',
        objection: 'The transaction has a valid Merkle proof, so the payment is good.',
        goodAnswer: 'The proof only shows that the transaction is under that root. The block could still contain an invalid or double-spent transaction, so validity has to be checked separately.',
        nearMiss: 'Yes, because the root would not match otherwise.',
      }),
      teachBackFamily({
        title: 'Merkle proofs',
        rule: 'States that a proof is the sibling hash at each level from the leaf to the root.',
        why: 'Explains that recomputing the root commits to the leaf, every sibling and their sides.',
        boundary: merkleBoundary,
        goodAnswer: 'Draws four leaves, proves one with two siblings and shows what a swapped side does.',
        nearMiss: 'Says the root contains all the data.',
      }),
    ],
    misconceptions: [
      {
        code: 'MP_INCLUSION_PROVES_VALIDITY',
        statement: 'A valid inclusion proof shows that the transaction is valid.',
        critical: true,
        temptingAnswer: 'It is in the block, so it must be fine.',
        discriminatingFollowUp: 'Can a miner put a double spend in a tree and give you a correct path to it?',
      },
      {
        code: 'MP_ORDER_IRRELEVANT',
        statement: 'It does not matter which side a sibling goes on.',
        critical: false,
        temptingAnswer: 'The same two hashes always give the same parent.',
        discriminatingFollowUp: 'Is the hash of AB equal to the hash of BA?',
      },
      {
        code: 'MP_NEEDS_EVERY_LEAF',
        statement: 'You need every leaf to check a single one.',
        critical: false,
        temptingAnswer: 'Collect all the other leaves and rebuild the tree.',
        discriminatingFollowUp: 'Which hashes do you need if someone already gives you the parent of the other half?',
      },
    ],
    remediation: 'Draw a tree with four leaves. Cover three of them and ask for the fewest hashes that still give the root.',
  },
}

const txBoundary = 'A signature shows that the key holder approved this exact transaction. Only an agreed order of transactions settles which of two approved spends counts.'

const transactionAuthorization: CuratedConcept = {
  id: TX,
  slug: 'tx-auth-utxo',
  aliases: ['UTXO', 'Unspent transaction output', 'Double spend', 'Transaction signature'],
  contract: {
    v: 1,
    title: 'Transaction authorization and unspent outputs',
    definition:
      'A transaction spends whole unspent outputs and creates new ones. It is valid only when the owners signed it, every input is still unspent at that point in the order, and it creates no extra value.',
    objective: {
      verb: 'judge',
      object: 'an ordered list of transactions against the current set of unspent outputs',
      boundary: txBoundary,
    },
    exclusions: ['Scripts and multisignature', 'Fees and coinbase rewards', 'Account-based ledgers'],
    qualifiers: { ledger: 'UTXO' },
    band: 'intermediate',
    executable: true,
    recall: {
      objectiveId: `${TX}:recall`,
      prompt: 'What must be true before a node accepts a transaction that spends an output?',
      families: ['recall'],
    },
    families: [
      recallFamily({
        title: 'transaction validity',
        prompt: 'What must be true before a node accepts a transaction that spends an output?',
        identify: 'Names the owner\'s signature, inputs that are still unspent, and outputs no larger than inputs.',
        mechanism: 'Says that accepting a transaction removes its inputs from the unspent set, so a second spend finds nothing there.',
        goodAnswer: 'The owner signed it, the outputs it spends are still unspent, and it does not create value. Accepting it removes those outputs, so spending them again fails.',
        nearMiss: 'The signature has to be valid.',
      }),
      distinguishFamily({
        title: 'Outputs or balances',
        prompt: 'A wallet shows "balance: 50". What does the ledger store instead, and what happens when that wallet pays 8 from a single output of 50?',
        distinguish: 'Says that the ledger stores separate unspent outputs, and the balance is a sum made by the wallet.',
        explain: 'Says that the whole output is used up and the remaining 42 comes back as a new output.',
        goodAnswer: 'It stores outputs. Paying 8 spends the whole 50 and creates two new outputs, 8 for the receiver and 42 back to me.',
        nearMiss: 'It subtracts 8 from the 50 stored for my address.',
      }),
      stageFamily({
        id: 'utxo-verdicts',
        title: 'Judge an ordered list of transactions',
        stageKind: 'utxo-ledger',
        kind: 'application',
        band: 'intermediate',
        prompt: 'Process these transactions in order. Accept each one or give the first reason to reject it.',
        criteria: {
          authorization: 'Rejects a spend signed by someone other than the owner, and one whose signature does not verify.',
          'unspent-inputs': 'Accepts spends of outputs that exist and are unspent at that point, and rejects the double spend.',
          conservation: 'Rejects the transaction that creates more than it spends.',
        },
        requires: [HASH],
        discriminates: ['TX_SIGNATURE_PREVENTS_DOUBLE_SPEND', 'TX_ANY_VALID_SIGNATURE_SPENDS'],
        goodAnswer: 'Updates the unspent set after each accepted transaction and leaves it alone after each rejected one.',
        nearMiss: 'Accepts everything with a valid signature.',
      }),
      stageFamily({
        id: 'double-spend-ordering',
        title: 'Resolve a double spend under different orders',
        stageKind: 'utxo-ledger',
        kind: 'transfer',
        band: 'difficult',
        prompt: 'Two correctly signed transactions spend the same output. Say which one takes effect under each agreed order, and what settles it.',
        criteria: {
          'winner-per-order': 'Names the spend that comes first under each order.',
          'order-decides': 'Says that the agreed order settles the conflict.',
        },
        requires: [HASH],
        discriminates: ['TX_SIGNATURE_PREVENTS_DOUBLE_SPEND'],
        goodAnswer: 'Whichever comes first in the agreed order. Both signatures are good.',
        nearMiss: 'The second one has an invalid signature.',
      }),
      defenseFamily({
        title: 'transaction authorization',
        objection: 'Digital signatures already stop double spending, so nodes do not need to agree on anything else.',
        goodAnswer: 'The owner can sign two different spends of the same output, and both signatures verify. Nodes need one agreed order to know which came first.',
        nearMiss: 'Right, because the second signature would be rejected.',
      }),
      teachBackFamily({
        title: 'unspent outputs',
        rule: 'States the three checks: owner\'s signature, unspent inputs, no created value.',
        why: 'Explains that accepted transactions change the unspent set, so order matters.',
        boundary: txBoundary,
        goodAnswer: 'Follows one output through a payment with change, then shows a second spend failing.',
        nearMiss: 'Describes moving coins between accounts.',
      }),
    ],
    misconceptions: [
      {
        code: 'TX_SIGNATURE_PREVENTS_DOUBLE_SPEND',
        statement: 'A valid signature is enough to prevent double spending.',
        critical: true,
        temptingAnswer: 'It is correctly signed, so accept it.',
        discriminatingFollowUp: 'Can the owner sign two transactions that spend the same output?',
      },
      {
        code: 'TX_ANY_VALID_SIGNATURE_SPENDS',
        statement: 'Any signature that verifies can spend an output.',
        critical: true,
        temptingAnswer: 'The signature verifies, so the spend is allowed.',
        discriminatingFollowUp: 'Under whose key does it verify, and who owns the output?',
      },
      {
        code: 'TX_OUTPUT_SPENT_IN_PART',
        statement: 'An output can be spent in part, and the rest stays where it was.',
        critical: false,
        temptingAnswer: 'Paying 8 out of 50 leaves 42 in the same output.',
        discriminatingFollowUp: 'After that payment, which outputs exist and who created each one?',
      },
    ],
    remediation: 'Keep a paper list of unspent outputs. Cross one out and write the new ones for each accepted transaction.',
  },
}

const powBoundary = 'Work makes rewriting history expensive. It does not make a block valid, and a buried block is only ever less likely to be reversed, never final.'

const forkChoice: CuratedConcept = {
  id: POW,
  slug: 'pow-fork-choice',
  aliases: ['Proof of work', 'Fork choice', 'Nakamoto consensus', 'Chain reorganization', 'Reorg'],
  contract: {
    v: 1,
    title: 'Proof of work and fork choice',
    definition:
      'A block\'s hash must fall below a target, which takes many tries to reach and one hash to check. Nodes follow the valid branch with the most accumulated work, and keep the one they already follow on a tie.',
    objective: {
      verb: 'determine',
      object: 'which tip a node follows, which blocks it undoes, and when a hidden branch takes over',
      boundary: powBoundary,
    },
    exclusions: ['Difficulty adjustment', 'Mining rewards and game theory', 'Proof of stake'],
    qualifiers: { consensus: 'proof of work, most accumulated work' },
    band: 'intermediate',
    executable: true,
    recall: {
      objectiveId: `${POW}:recall`,
      prompt: 'Two valid branches compete. How does a proof-of-work node choose, and why is that choice hard to attack?',
      families: ['recall'],
    },
    families: [
      recallFamily({
        title: 'fork choice',
        prompt: 'Two valid branches compete. How does a proof-of-work node choose, and why is that choice hard to attack?',
        identify: 'Says that the node follows the branch with the most accumulated work.',
        mechanism: 'Says that an attacker must redo the work of the replaced blocks and overtake miners who keep adding more.',
        goodAnswer: 'It follows the branch with the most total work. To replace an old block you redo its work and all the work after it, while everyone else keeps extending the chain.',
        nearMiss: 'It follows the branch it received first.',
      }),
      distinguishFamily({
        title: 'Finding or checking work',
        prompt: 'Finding a block can take trillions of hashes. How many does it take to check one, and what is the difference between the two?',
        distinguish: 'Says that finding takes many random tries and checking takes one hash.',
        explain: 'Says that hash output cannot be steered, so trying nonces is the only way to meet a target.',
        goodAnswer: 'One. You cannot aim for a low hash, so the miner has to keep guessing, but anyone can hash the result once and compare it with the target.',
        nearMiss: 'Checking repeats the miner\'s work, only faster.',
      }),
      stageFamily({
        id: 'fork-choice-reorg',
        title: 'Choose a tip and trace the reorganization',
        stageKind: 'fork-choice',
        kind: 'application',
        band: 'intermediate',
        prompt: 'The node learns about new branches. Which tip does it follow now? Which blocks does it disconnect, and which does it connect?',
        criteria: {
          'selects-tip': 'Follows the tip with strictly more accumulated work, and stays put on a tie.',
          'traces-reorg': 'Undoes exactly the old blocks after the fork and applies exactly the new ones.',
        },
        requires: [HASH],
        discriminates: ['PW_LONGEST_BY_COUNT', 'PW_TIE_REORGS'],
        goodAnswer: 'Adds up 2^n along each branch and walks back to the common ancestor.',
        nearMiss: 'Follows the branch with the most blocks.',
      }),
      stageFamily({
        id: 'private-fork-race',
        title: 'Find when a hidden branch takes over',
        stageKind: 'fork-choice',
        kind: 'transfer',
        band: 'difficult',
        prompt: 'An attacker mines in secret. After which event could publishing that branch make nodes switch, and which honest blocks would be undone?',
        criteria: {
          'reorg-threshold': 'Names the first event where the hidden branch has strictly more work, or says it never happens.',
          'reversed-blocks': 'Names every honest block found after the fork up to that event.',
        },
        requires: [HASH],
        discriminates: ['PW_TIE_REORGS'],
        goodAnswer: 'Catching up is not enough. The hidden branch has to be one block ahead.',
        nearMiss: 'As soon as both branches have the same length.',
      }),
      defenseFamily({
        title: 'fork choice',
        objection: 'A payment with six confirmations can never be reversed.',
        goodAnswer: 'Six blocks make a reversal very unlikely for an attacker with little of the mining power. Someone with more than half will eventually overtake any depth, so it is a probability and depends on that share.',
        nearMiss: 'Right, the protocol locks blocks after six confirmations.',
      }),
      teachBackFamily({
        title: 'fork choice',
        rule: 'States that nodes follow the valid branch with the most accumulated work.',
        why: 'Explains that a replacement must redo the buried work and overtake new work.',
        boundary: powBoundary,
        goodAnswer: 'Compares a short heavy branch with a long light one and shows which wins.',
        nearMiss: 'Says the longest chain wins, with no mention of work.',
      }),
    ],
    misconceptions: [
      {
        code: 'PW_LONGEST_BY_COUNT',
        statement: 'The branch with the most blocks always wins.',
        critical: true,
        temptingAnswer: 'Five blocks beat three.',
        discriminatingFollowUp: 'What if each of the three blocks took four times as much work?',
      },
      {
        code: 'PW_TIE_REORGS',
        statement: 'A branch with equal work makes the node switch.',
        critical: false,
        temptingAnswer: 'It caught up, so the node moves over.',
        discriminatingFollowUp: 'What would two nodes do if both kept switching on every tie?',
      },
      {
        code: 'PW_CONFIRMATIONS_ARE_FINAL',
        statement: 'A block with enough confirmations can never be reversed.',
        critical: false,
        temptingAnswer: 'After six blocks it is permanent.',
        discriminatingFollowUp: 'What if the attacker has sixty percent of the mining power?',
      },
    ],
    remediation: 'Write the work above each block and add it up per branch before choosing a tip.',
  },
}

const buildBoundary = 'Every full node checks all the rules itself. Work alone proves cost, and the model leaves out rewards, fees and networking.'

const minimalChain: CuratedConcept = {
  id: BUILD,
  slug: 'build-minimal-chain',
  aliases: ['Block validation', 'Build a block', 'Full node validation', 'Minimal blockchain'],
  contract: {
    v: 1,
    title: 'Build and validate a block by hand',
    definition:
      'A valid block extends the best tip, commits to its ordered transactions through the Merkle root, meets the network\'s target, and contains only transactions that are valid in that order.',
    objective: {
      verb: 'assemble',
      object: 'a block that an independent validator accepts, and find the rule that a bad block breaks',
      boundary: buildBoundary,
    },
    exclusions: ['Coinbase rewards and fees', 'Peer-to-peer networking', 'Difficulty adjustment'],
    qualifiers: { ledger: 'UTXO', consensus: 'proof of work' },
    band: 'difficult',
    executable: true,
    recall: {
      objectiveId: `${BUILD}:recall`,
      prompt: 'What does a full node check before it accepts a new block?',
      families: ['recall'],
    },
    families: [
      recallFamily({
        title: 'block validation',
        prompt: 'What does a full node check before it accepts a new block?',
        identify: 'Names the parent link, the Merkle root, the work target and the validity of every transaction.',
        mechanism: 'Says why they are separate: the header commits to the body, and work says nothing about whether the transactions follow the rules.',
        goodAnswer: 'It extends a known block, the root matches the transactions, the hash meets the required target, and each transaction is valid in order. Work only shows effort, so the node still checks every transaction.',
        nearMiss: 'It checks that the hash has enough zeros.',
      }),
      distinguishFamily({
        title: 'Header or body',
        prompt: 'A light client downloads only block headers. What can it check, and what does it have to trust?',
        distinguish: 'Says that headers show links and work, while transaction validity needs the body.',
        explain: 'Says that the root commits to the transactions and does not say that they follow the rules.',
        goodAnswer: 'It can check links, targets and inclusion proofs. It trusts that miners did not include invalid transactions, since the root only fixes which ones they are.',
        nearMiss: 'It can check everything, because the header contains the root.',
      }),
      stageFamily({
        id: 'minimal-block-assembly',
        title: 'Assemble a valid block',
        stageKind: 'block-builder',
        kind: 'application',
        band: 'difficult',
        prompt: 'Build the next block by hand: choose the parent, choose and order the transactions, set the Merkle root, and find a nonce.',
        criteria: {
          'extends-best-tip': 'Extends the tip with the most accumulated work at the next height.',
          'valid-transactions': 'Includes every transaction that can be valid together and no other.',
          'commits-body': 'Sets the Merkle root of exactly those transactions in that order.',
          'meets-target': 'Finds a nonce that meets the required target.',
        },
        requires: [HASH, MERKLE, TX, POW],
        discriminates: ['BC_DOUBLE_SPEND_FITS_IN_BLOCK'],
        goodAnswer: 'A block that passes the same validator the network uses.',
        nearMiss: 'A block with enough zeros that contains a double spend.',
      }),
      stageFamily({
        id: 'block-audit',
        title: 'Audit candidate blocks',
        stageKind: 'block-builder',
        kind: 'transfer',
        band: 'difficult',
        prompt: 'Five blocks arrive. Accept each one or name the rule it breaks.',
        criteria: {
          'checks-header': 'Finds every wrong parent, wrong Merkle root and missed target.',
          'checks-transactions': 'Rejects the block with an invalid transaction and accepts the valid one.',
        },
        requires: [HASH, MERKLE, TX, POW],
        discriminates: ['BC_POW_PROVES_TX_VALIDITY', 'BC_MINER_PICKS_TARGET'],
        goodAnswer: 'Checks each rule separately instead of stopping at the hash.',
        nearMiss: 'Accepts every block whose hash meets its own target.',
      }),
      defenseFamily({
        title: 'block validation',
        objection: 'Miners spend a fortune on proof of work, so a block they publish must contain valid transactions.',
        goodAnswer: 'The work only shows that effort was spent on that header. A miner can do it over a block with a double spend, and full nodes will reject it whatever it cost.',
        nearMiss: 'Yes, nobody would waste that much electricity.',
      }),
      teachBackFamily({
        title: 'block validation',
        rule: 'Lists the checks: parent, Merkle root, target and transactions.',
        why: 'Explains what each check rules out and why none of them replaces another.',
        boundary: buildBoundary,
        goodAnswer: 'Builds a two-transaction block step by step, then breaks one rule at a time.',
        nearMiss: 'Lists the header fields without saying what they prevent.',
      }),
    ],
    misconceptions: [
      {
        code: 'BC_POW_PROVES_TX_VALIDITY',
        statement: 'Enough proof of work means the transactions are valid.',
        critical: true,
        temptingAnswer: 'The hash meets the target, so the block is valid.',
        discriminatingFollowUp: 'Could a miner do the same work over a block that spends one output twice?',
      },
      {
        code: 'BC_DOUBLE_SPEND_FITS_IN_BLOCK',
        statement: 'Conflicting transactions can go in one block as long as each is valid alone.',
        critical: true,
        temptingAnswer: 'Both are correctly signed, so include both.',
        discriminatingFollowUp: 'What is left in the unspent set when a node reaches the second one?',
      },
      {
        code: 'BC_MINER_PICKS_TARGET',
        statement: 'A block is fine if it meets the target written in its own header.',
        critical: false,
        temptingAnswer: 'The header asks for five zero bits and the hash has five.',
        discriminatingFollowUp: 'What would stop a miner from writing a target of zero?',
      },
    ],
    remediation: 'Validate a finished block with a checklist. Break one field at a time and see which check catches it.',
  },
}

export const CONCEPTS: readonly CuratedConcept[] = [
  hashCommitments,
  merkleProofs,
  transactionAuthorization,
  forkChoice,
  minimalChain,
]

export const CONCEPT_IDS = { hash: HASH, merkle: MERKLE, transactions: TX, forkChoice: POW, build: BUILD } as const
