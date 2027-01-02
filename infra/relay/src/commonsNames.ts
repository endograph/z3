/**
 * Names for addresses. Two words and a number: a name of this form can never be one that means
 * something, such as `login`, `www` or `_psl`. Words are plain, short and hard to mistake.
 */
const FIRST =
  "amber autumn bold brave bright brisk calm candid cedar clever cobalt copper coral cosmic crisp curious daring dawn deep eager early easy fair fleet fresh gentle glad golden grand green happy hazel honest humble ivory jolly keen kind lively lucky lunar mellow merry mild misty modest noble north olive patient placid polar proud quick quiet rapid ready river rustic sandy silent silver simple sleek smooth snowy solar solid south spring steady still summer sunny swift tidy tranquil upland velvet vivid warm wild winter wise witty".split(
    " ",
  );
const SECOND =
  "acorn alpaca anchor antler badger basin beacon beaver birch bison breeze bridge brook canyon castle cliff comet condor cove crane creek delta dolphin dune eagle ember falcon fern ferret field finch fjord forest fox garden gecko glacier grove harbor hare hawk heron hill island jaguar kestrel koala lagoon lake lantern lark lemur lynx maple marten meadow meteor moose mountain oak orchard osprey otter owl panda pebble pelican pine planet plover pond puffin quail rabbit raven reef robin salmon seal sparrow spruce squirrel starling stone summit swan thicket tiger toucan trail turtle valley walrus willow wombat wren yak".split(
    " ",
  );

export function randomAddressName(): string {
  const [first, second, number] = crypto.getRandomValues(new Uint32Array(3)) as unknown as [
    number,
    number,
    number,
  ];
  return `${FIRST[first % FIRST.length]}-${SECOND[second % SECOND.length]}-${100 + (number % 900)}`;
}
