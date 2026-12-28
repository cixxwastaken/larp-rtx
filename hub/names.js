// Hub names: <Adjective><Noun>-<3 digits>, for example QuietFalcon-417.
// 100 plain, inoffensive words each, checked by hand.

export const ADJECTIVES = [
  'Quiet', 'Brave', 'Calm', 'Clever', 'Bright', 'Gentle', 'Swift', 'Steady', 'Lucky', 'Merry',
  'Noble', 'Polite', 'Proud', 'Rapid', 'Silent', 'Sunny', 'Witty', 'Zesty', 'Amber', 'Azure',
  'Bold', 'Breezy', 'Cosmic', 'Crisp', 'Daring', 'Eager', 'Fancy', 'Fluffy', 'Frosty', 'Golden',
  'Grand', 'Happy', 'Humble', 'Jolly', 'Keen', 'Kind', 'Lively', 'Lunar', 'Mellow', 'Mighty',
  'Misty', 'Nimble', 'Odd', 'Plucky', 'Quick', 'Quirky', 'Radiant', 'Rustic', 'Shiny', 'Sleek',
  'Smooth', 'Snowy', 'Spry', 'Stormy', 'Sturdy', 'Subtle', 'Tidy', 'Tiny', 'Vivid', 'Warm', 'Wild',
  'Wise', 'Young', 'Agile', 'Ashen', 'Balmy', 'Candid', 'Cheery', 'Dapper', 'Dusty', 'Earnest',
  'Fair', 'Fresh', 'Glad', 'Hardy', 'Hazy', 'Ivory', 'Jaunty', 'Leafy', 'Lithe', 'Mossy', 'Neat',
  'Olive', 'Peppy', 'Placid', 'Rosy', 'Ruddy', 'Sandy', 'Serene', 'Silver', 'Slow', 'Spiffy',
  'Tawny', 'Upbeat', 'Velvet', 'Woolly', 'Zippy', 'Tender', 'Cozy', 'Brisk',
]

export const NOUNS = [
  'Falcon', 'Otter', 'Badger', 'Heron', 'Lynx', 'Maple', 'Willow', 'Comet', 'Harbor', 'Meadow',
  'Pebble', 'River', 'Summit', 'Thistle', 'Walnut', 'Beacon', 'Canyon', 'Cedar', 'Cinder',
  'Clover', 'Cobble', 'Coral', 'Cricket', 'Dune', 'Ember', 'Fern', 'Finch', 'Fjord', 'Flint',
  'Garnet', 'Glacier', 'Grove', 'Hawk', 'Hazel', 'Icicle', 'Island', 'Jasper', 'Juniper',
  'Kestrel', 'Lantern', 'Lark', 'Lagoon', 'Marble', 'Marten', 'Mesa', 'Moose', 'Nectar', 'Orchid',
  'Osprey', 'Panda', 'Pine', 'Plover', 'Prairie', 'Quartz', 'Rabbit', 'Raven', 'Reef', 'Ridge',
  'Robin', 'Sable', 'Sparrow', 'Spruce', 'Squirrel', 'Starling', 'Stone', 'Swan', 'Tundra',
  'Turtle', 'Valley', 'Violet', 'Wren', 'Yak', 'Zephyr', 'Acorn', 'Bison', 'Bramble', 'Brook',
  'Cactus', 'Cove', 'Daisy', 'Eagle', 'Fox', 'Gecko', 'Ibis', 'Koala', 'Lotus', 'Marsh', 'Newt',
  'Oak', 'Pear', 'Quail', 'Rowan', 'Tulip', 'Vole', 'Wolf', 'Aspen', 'Birch', 'Crane', 'Drake',
  'Egret',
]

// randomInt(n) returns a whole number from 0 to n - 1.
export function randomName(randomInt) {
  const digits = String(randomInt(1000)).padStart(3, '0')
  return `${ADJECTIVES[randomInt(ADJECTIVES.length)]}${NOUNS[randomInt(NOUNS.length)]}-${digits}`
}

// The shape every generated name has. A name that doesn't match it was given by a moderator (a custom name).
export const RANDOM_NAME = /^[A-Z][a-z]+[A-Z][a-z]+-\d{3}$/
export const isRandomName = name => typeof name === 'string' && RANDOM_NAME.test(name)

const CUSTOM_NAME = /^[A-Za-z][A-Za-z0-9_-]{2,19}$/
// Letters then a dash and three digits, in any case: close enough to a generated name to pass for one.
const LOOKS_GENERATED = /^[A-Za-z]+-\d{3}$/
const RESERVED = new Set(['admin', 'moderator', 'mod', 'larprtx', 'system', 'hub', 'deleted', 'deleted_player', 'deleted-player'])

// Why a custom name can't be used, or null. Says nothing about whether someone already has it.
export function nameProblem(name) {
  if (typeof name !== 'string' || !CUSTOM_NAME.test(name) || LOOKS_GENERATED.test(name)) return 'bad'
  if (RESERVED.has(name.toLowerCase())) return 'reserved'
  return null
}
