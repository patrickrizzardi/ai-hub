export interface Emoji {
  readonly char: string;
  readonly name: string;
  readonly words: string;
}

export interface EmojiGroup {
  readonly id: string;
  readonly title: string;
  readonly mark: string;
  readonly emoji: ReadonlyArray<Emoji>;
}

const parse = (table: string): ReadonlyArray<Emoji> =>
  table
    .trim()
    .split('\n')
    .map((line) => {
      const [char = '', name = '', words = ''] = line.split('|');
      return { char: char.trim(), name: name.trim(), words: words.trim() };
    });

export const quickReactions: ReadonlyArray<Emoji> = parse(`
👍|thumbs up|yes approve ok agree good like
❤️|red heart|love like
🎉|party popper|celebrate congratulations hooray tada
😂|face with tears of joy|laugh funny lol
🙏|folded hands|thanks please pray
👀|eyes|look watching see
🤔|thinking face|hmm wonder unsure
👎|thumbs down|no disapprove bad dislike
`);

export const emojiGroups: ReadonlyArray<EmojiGroup> = [
  {
    id: 'smileys',
    title: 'Smileys',
    mark: '😀',
    emoji: parse(`
😀|grinning face|smile happy
😃|grinning face with big eyes|smile happy
😄|grinning face with smiling eyes|smile happy
😁|beaming face with smiling eyes|grin happy
😆|grinning squinting face|laugh happy
😅|grinning face with sweat|relief nervous
🤣|rolling on the floor laughing|laugh funny lol
😂|face with tears of joy|laugh funny lol
🙂|slightly smiling face|smile fine
🙃|upside down face|silly sarcasm
😉|winking face|wink joke
😊|smiling face with smiling eyes|blush happy
😇|smiling face with halo|angel innocent
🥰|smiling face with hearts|love adore
😍|smiling face with heart eyes|love wow
🤩|star struck|wow amazing excited
😘|face blowing a kiss|kiss love
😋|face savoring food|yum tasty
😛|face with tongue|silly playful
😜|winking face with tongue|silly joke
🤪|zany face|crazy silly
😎|smiling face with sunglasses|cool
🤓|nerd face|geek clever
🤗|smiling face with open hands|hug
🤭|face with hand over mouth|oops giggle
🫡|saluting face|respect roger ok
🤫|shushing face|quiet secret
🤔|thinking face|hmm wonder unsure
🫠|melting face|embarrassed dissolve
🤨|face with raised eyebrow|skeptical doubt
😐|neutral face|meh
😑|expressionless face|blank
😶|face without mouth|speechless silent
🙄|face with rolling eyes|annoyed whatever
😏|smirking face|smug
😬|grimacing face|awkward yikes
😮|face with open mouth|surprised wow
😲|astonished face|shocked
🥱|yawning face|tired bored
😴|sleeping face|sleep tired
😌|relieved face|calm relief
😔|pensive face|sad thoughtful
😢|crying face|sad tear
😭|loudly crying face|sob sad
😤|face with steam from nose|frustrated proud
😡|enraged face|angry mad
🤯|exploding head|mind blown
😱|face screaming in fear|scared shock
😳|flushed face|embarrassed
🥺|pleading face|please puppy eyes
😰|anxious face with sweat|worried nervous
🤒|face with thermometer|sick ill
🤕|face with head bandage|hurt injured
🤢|nauseated face|sick disgust
🥳|partying face|celebrate party
🥹|face holding back tears|touched grateful
😵|face with crossed out eyes|dizzy
🤐|zipper mouth face|secret quiet
👻|ghost|boo halloween
💀|skull|dead dying funny
🤖|robot|bot ai
`),
  },
  {
    id: 'people',
    title: 'People',
    mark: '👋',
    emoji: parse(`
👋|waving hand|hello hi bye
🤚|raised back of hand|stop
✋|raised hand|stop high five
🖖|vulcan salute|spock
👌|ok hand|perfect okay
🤌|pinched fingers|italian
🤏|pinching hand|small tiny
✌️|victory hand|peace
🤞|crossed fingers|luck hope
🤟|love you gesture|rock
🤘|sign of the horns|rock metal
👈|backhand index pointing left|left
👉|backhand index pointing right|right
👆|backhand index pointing up|up
👇|backhand index pointing down|down
☝️|index pointing up|one
👍|thumbs up|yes approve ok agree good like
👎|thumbs down|no disapprove bad dislike
✊|raised fist|power solidarity
👊|oncoming fist|punch bump
👏|clapping hands|applause bravo
🙌|raising hands|celebrate hooray
🫶|heart hands|love care
👐|open hands|jazz hands
🤝|handshake|deal agreement
🙏|folded hands|thanks please pray
✍️|writing hand|write
💪|flexed biceps|strong muscle
🧠|brain|smart think
👀|eyes|look watching see
👁️|eye|see
👂|ear|listen
👃|nose|smell
🫂|people hugging|hug comfort
🧑‍💻|technologist|developer coder
🤷|person shrugging|dunno unsure
🤦|person facepalming|facepalm
🙋|person raising hand|question volunteer
`),
  },
  {
    id: 'nature',
    title: 'Nature',
    mark: '🌿',
    emoji: parse(`
🐶|dog face|puppy pet
🐱|cat face|kitten pet
🐭|mouse face|rodent
🐰|rabbit face|bunny
🦊|fox|clever
🐻|bear|animal
🐼|panda|animal
🐨|koala|animal
🐯|tiger face|animal
🦁|lion|animal
🐸|frog|toad
🐵|monkey face|animal
🙈|see no evil monkey|shy
🙉|hear no evil monkey|monkey
🙊|speak no evil monkey|oops
🐔|chicken|bird
🐧|penguin|bird
🐦|bird|tweet
🦄|unicorn|magic
🐝|honeybee|bee
🐛|bug|insect
🦋|butterfly|insect
🐌|snail|slow
🐞|lady beetle|ladybug
🐢|turtle|slow
🐍|snake|python
🐙|octopus|sea
🐳|spouting whale|sea
🐬|dolphin|sea
🌱|seedling|plant grow
🌿|herb|plant leaf
🍀|four leaf clover|luck
🌲|evergreen tree|forest
🌳|deciduous tree|forest
🌵|cactus|desert
🌸|cherry blossom|flower spring
🌹|rose|flower
🌻|sunflower|flower
🍄|mushroom|fungus
🌍|globe showing europe africa|earth world
🌙|crescent moon|night
⭐|star|favorite
🌟|glowing star|sparkle
✨|sparkles|magic shiny
⚡|high voltage|fast lightning
🔥|fire|hot lit
🌈|rainbow|colour
☀️|sun|sunny
☁️|cloud|weather
❄️|snowflake|cold winter
💧|droplet|water
🌊|water wave|sea ocean
`),
  },
  {
    id: 'food',
    title: 'Food',
    mark: '🍕',
    emoji: parse(`
🍎|red apple|fruit
🍐|pear|fruit
🍊|tangerine|fruit orange
🍋|lemon|fruit
🍌|banana|fruit
🍉|watermelon|fruit
🍇|grapes|fruit
🍓|strawberry|fruit
🍒|cherries|fruit
🍑|peach|fruit
🥭|mango|fruit
🍍|pineapple|fruit
🥥|coconut|fruit
🥝|kiwi fruit|fruit
🍅|tomato|vegetable
🥑|avocado|fruit
🥦|broccoli|vegetable
🥕|carrot|vegetable
🌽|ear of corn|vegetable
🌶️|hot pepper|spicy
🥐|croissant|bread
🍞|bread|loaf
🧀|cheese wedge|dairy
🍳|cooking|egg pan
🥞|pancakes|breakfast
🥓|bacon|breakfast
🍔|hamburger|burger
🍟|french fries|chips
🍕|pizza|slice
🌭|hot dog|sausage
🌮|taco|mexican
🌯|burrito|wrap
🍝|spaghetti|pasta
🍜|steaming bowl|noodles ramen
🍣|sushi|fish
🍤|fried shrimp|prawn
🍦|soft ice cream|dessert
🍩|doughnut|dessert
🍪|cookie|biscuit
🎂|birthday cake|celebrate
🍰|shortcake|dessert
🍫|chocolate bar|sweet
🍿|popcorn|movie
☕|hot beverage|coffee tea
🍵|teacup without handle|tea
🍺|beer mug|drink
🍻|clinking beer mugs|cheers
🥂|clinking glasses|cheers toast
🍷|wine glass|drink
🍾|bottle with popping cork|celebrate
`),
  },
  {
    id: 'activities',
    title: 'Activities',
    mark: '⚽',
    emoji: parse(`
⚽|soccer ball|football
🏀|basketball|sport
🏈|american football|sport
⚾|baseball|sport
🎾|tennis|sport
🏐|volleyball|sport
🏓|ping pong|table tennis
🥊|boxing glove|fight
🎯|bullseye|target goal
🎳|bowling|sport
⛳|flag in hole|golf
🏆|trophy|win prize
🥇|first place medal|gold win
🥈|second place medal|silver
🥉|third place medal|bronze
🏅|sports medal|award
🎮|video game|controller play
🕹️|joystick|game
🎲|game die|dice luck
🧩|puzzle piece|jigsaw
🎨|artist palette|art paint
🎭|performing arts|theatre
🎬|clapper board|movie film
🎤|microphone|sing
🎧|headphone|music
🎵|musical note|music
🎸|guitar|music
🥁|drum|music
🎹|musical keyboard|piano
🚀|rocket|launch ship fast
✈️|airplane|travel flight
🚗|automobile|car
🚲|bicycle|bike
🏁|chequered flag|finish race
🏠|house|home
🎉|party popper|celebrate congratulations hooray tada
🎊|confetti ball|celebrate
🎈|balloon|party
🎁|wrapped gift|present
`),
  },
  {
    id: 'objects',
    title: 'Objects',
    mark: '💡',
    emoji: parse(`
💡|light bulb|idea
🔦|flashlight|torch
🕯️|candle|light
📱|mobile phone|smartphone
💻|laptop|computer
🖥️|desktop computer|monitor
⌨️|keyboard|type
🖱️|computer mouse|click
💾|floppy disk|save
💿|optical disk|cd
📷|camera|photo
📸|camera with flash|photo
🎥|movie camera|video
📺|television|tv
📻|radio|audio
⏰|alarm clock|time
⏳|hourglass not done|waiting
⌛|hourglass done|time
🔋|battery|power
🔌|electric plug|power
💰|money bag|cash
💸|money with wings|spend
💳|credit card|pay
🔑|key|unlock
🔒|locked|secure
🔓|unlocked|open
🔨|hammer|build
🛠️|hammer and wrench|tools fix
🔧|wrench|tool fix
⚙️|gear|settings
🧰|toolbox|tools
🔬|microscope|science
🔭|telescope|space
💊|pill|medicine
🧪|test tube|experiment
📦|package|box ship
📌|pushpin|pin
📎|paperclip|attach
✏️|pencil|write edit
📝|memo|note write
📚|books|read
📖|open book|read
📰|newspaper|news
📧|e mail|email message
📣|megaphone|announce
🔔|bell|notification
🔍|magnifying glass tilted left|search find
🧯|fire extinguisher|safety
🪲|beetle|bug
`),
  },
  {
    id: 'symbols',
    title: 'Symbols',
    mark: '✅',
    emoji: parse(`
❤️|red heart|love like
🧡|orange heart|love
💛|yellow heart|love
💚|green heart|love
💙|blue heart|love
💜|purple heart|love
🖤|black heart|love
🤍|white heart|love
💔|broken heart|sad
💕|two hearts|love
💯|hundred points|perfect score
✅|check mark button|done yes ok
☑️|check box with check|done
✔️|check mark|done yes
❌|cross mark|no wrong
❎|cross mark button|no
⭕|hollow red circle|circle
❓|red question mark|question
❔|white question mark|question
❗|red exclamation mark|important
❕|white exclamation mark|important
‼️|double exclamation mark|important
⚠️|warning|caution
🚫|prohibited|no forbidden
⛔|no entry|stop
🛑|stop sign|halt
🔴|red circle|stop
🟠|orange circle|circle
🟡|yellow circle|circle
🟢|green circle|go ok
🔵|blue circle|circle
🟣|purple circle|circle
⚫|black circle|circle
⚪|white circle|circle
➕|plus|add
➖|minus|remove
✖️|multiply|times
➡️|right arrow|next
⬅️|left arrow|back
⬆️|up arrow|up
⬇️|down arrow|down
🔄|counterclockwise arrows button|refresh retry
🔁|repeat button|loop
♻️|recycling symbol|recycle
🆗|ok button|ok
🆕|new button|new
🆒|cool button|cool
🔝|top arrow|top
💬|speech balloon|chat comment
💭|thought balloon|thinking
🏳️|white flag|surrender
🚩|triangular flag|flag
`),
  },
];

export const allEmoji: ReadonlyArray<Emoji> = [
  ...new Map(emojiGroups.flatMap((group) => group.emoji).map((item) => [item.char, item])).values(),
];
