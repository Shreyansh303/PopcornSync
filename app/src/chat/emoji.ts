// Emojis by name in the chat, as in Discord: ":sob:" becomes 😭. The names are Discord's own. What goes over
// the wire and into the history is the emoji itself, so the other laptop needs nothing of this.

/** Each emoji with its names, the first one shown. The ones people use most come first: suggestions keep this order. */
const NAMES = `
😭 sob
😂 joy
💀 skull
❤️ heart
🔥 fire
🤣 rofl rolling_on_the_floor_laughing
🥹 face_holding_back_tears
👀 eyes
🙏 pray
👍 thumbsup +1 thumbup
👎 thumbsdown -1 thumbdown
🥺 pleading_face
😍 heart_eyes
🥰 smiling_face_with_3_hearts
😘 kissing_heart
😎 sunglasses
🤡 clown clown_face
🫡 saluting_face
🤔 thinking thinking_face
😳 flushed
🙄 rolling_eyes face_with_rolling_eyes
😏 smirk
🍿 popcorn
🎉 tada
✨ sparkles
💯 100
😀 grinning
😃 smiley
😄 smile
😁 grin
😆 laughing satisfied
😅 sweat_smile
🥲 smiling_face_with_tear
☺️ relaxed
😊 blush
😇 innocent
🙂 slight_smile slightly_smiling_face
🙃 upside_down upside_down_face
😉 wink
😌 relieved
😗 kissing
😙 kissing_smiling_eyes
😚 kissing_closed_eyes
😋 yum
😛 stuck_out_tongue
😝 stuck_out_tongue_closed_eyes
😜 stuck_out_tongue_winking_eye
🤪 zany_face
🤨 face_with_raised_eyebrow
🧐 face_with_monocle
🤓 nerd nerd_face
🥸 disguised_face
🤩 star_struck
🥳 partying_face
😒 unamused
😞 disappointed
😔 pensive
😟 worried
😕 confused
🙁 slight_frown slightly_frowning_face
☹️ frowning2 white_frowning_face
😣 persevere
😖 confounded
😫 tired_face
😩 weary
😢 cry
😤 triumph
😠 angry
😡 rage
🤬 face_with_symbols_over_mouth
🤯 exploding_head
🥵 hot_face
🥶 cold_face
😱 scream
😨 fearful
😰 cold_sweat
😥 disappointed_relieved
😓 sweat
🫣 face_with_peeking_eye
🤗 hugging hugging_face
🫢 face_with_open_eyes_and_hand_over_mouth
🤭 face_with_hand_over_mouth
🥱 yawning_face
🤫 shushing_face shush
🤥 lying_face liar
😶 no_mouth
😐 neutral_face
😑 expressionless
😬 grimacing
🫠 melting_face
🫨 shaking_face
😮‍💨 face_exhaling
😯 hushed
😦 frowning
😧 anguished
😮 open_mouth
😲 astonished
😴 sleeping
🤤 drooling_face drool
😪 sleepy
😵 dizzy_face
😵‍💫 face_with_spiral_eyes
🤐 zipper_mouth zipper_mouth_face
🥴 woozy_face
🤢 nauseated_face sick
🤮 face_vomiting
🤧 sneezing_face sneeze
😷 mask
🤒 thermometer_face face_with_thermometer
🤕 head_bandage face_with_head_bandage
🤑 money_mouth money_mouth_face
🤠 cowboy face_with_cowboy_hat
😈 smiling_imp
👿 imp
👹 japanese_ogre
👺 japanese_goblin
💩 poop poo shit hankey
👻 ghost
☠️ skull_crossbones skull_and_crossbones
👽 alien
👾 space_invader
🤖 robot robot_face
🎃 jack_o_lantern
😺 smiley_cat
😸 smile_cat
😹 joy_cat
😻 heart_eyes_cat
😼 smirk_cat
😽 kissing_cat
🙀 scream_cat
😿 crying_cat_face
😾 pouting_cat
🧡 orange_heart
💛 yellow_heart
💚 green_heart
💙 blue_heart
💜 purple_heart
🖤 black_heart
🤎 brown_heart
🤍 white_heart
🩷 pink_heart
💔 broken_heart
❤️‍🔥 heart_on_fire
❤️‍🩹 mending_heart
❣️ heart_exclamation
💕 two_hearts
💞 revolving_hearts
💓 heartbeat
💗 heartpulse
💖 sparkling_heart
💘 cupid
💝 gift_heart
💋 kiss
💌 love_letter
🫶 heart_hands
🤲 palms_up_together
👐 open_hands
🙌 raised_hands
👏 clap
🤝 handshake
👊 punch
✊ fist
🤛 left_facing_fist
🤜 right_facing_fist
🤞 fingers_crossed
✌️ v
🤟 love_you_gesture
🤘 metal
👌 ok_hand
🤏 pinching_hand
🤌 pinched_fingers
👈 point_left
👉 point_right
👆 point_up_2
👇 point_down
☝️ point_up
✋ raised_hand
🖐️ hand_splayed
🖖 vulcan
👋 wave
🤙 call_me
💪 muscle
🖕 middle_finger
✍️ writing_hand
👄 lips
🫦 biting_lip
👅 tongue
👂 ear
👃 nose
👁️ eye
🧠 brain
🫂 people_hugging
🤷 shrug person_shrugging
🤦 facepalm person_facepalming
🙅 no_good person_gesturing_no
🙆 person_gesturing_ok
🙋 raising_hand
🙇 bow
💁 information_desk_person person_tipping_hand
💃 dancer
🕺 man_dancing
👯 dancers people_with_bunny_ears_partying
🏃 runner person_running
🚶 walking person_walking
👶 baby
👑 crown
🥷 ninja
🦸 superhero
🦹 supervillain
🧛 vampire
🧟 zombie
🧙 mage
🎅 santa
👸 princess
🤴 prince
👼 angel
👮 cop police_officer
🕵️ detective spy
👫 couple
💏 couplekiss
💑 couple_with_heart
🎬 clapper
🎥 movie_camera
📽️ projector
🎞️ film_frames
📺 tv
🎟️ tickets
🎫 ticket
🎭 performing_arts
🎧 headphones
🎤 microphone
🔊 loud_sound
🔇 mute
🎵 musical_note
🎶 notes
🎸 guitar
🎹 musical_keyboard
🥁 drum
🎺 trumpet
🎻 violin
⏸️ pause_button
▶️ arrow_forward
⏪ rewind
⏩ fast_forward
⏯️ play_pause
💢 anger
💥 boom collision
💫 dizzy
💦 sweat_drops
💨 dash
💬 speech_balloon
💭 thought_balloon
💤 zzz
⭐ star
🌟 star2
⚡ zap
🎊 confetti_ball
✅ white_check_mark
✔️ heavy_check_mark
❌ x
❓ question
❗ exclamation
‼️ bangbang
⁉️ interrobang
⚠️ warning
🚫 no_entry_sign
⛔ no_entry
🔞 underage
🆗 ok
🆒 cool
🆕 new
🆘 sos
♾️ infinity
🔴 red_circle
🟢 green_circle
🔵 blue_circle
🏁 checkered_flag
🚩 triangular_flag_on_post
🏴‍☠️ pirate_flag
🏳️‍🌈 rainbow_flag
🐶 dog
🐱 cat
🐭 mouse
🐹 hamster
🐰 rabbit
🦊 fox
🐻 bear
🐼 panda_face
🐨 koala
🐯 tiger
🦁 lion lion_face
🐮 cow
🐷 pig
🐸 frog
🐵 monkey_face
🙈 see_no_evil
🙉 hear_no_evil
🙊 speak_no_evil
🐒 monkey
🦍 gorilla
🐔 chicken
🐧 penguin
🐦 bird
🐤 baby_chick
🦆 duck
🦅 eagle
🦉 owl
🦇 bat
🐺 wolf
🐗 boar
🐴 horse
🦄 unicorn
🐝 bee
🐛 bug
🦋 butterfly
🐌 snail
🐞 lady_beetle
🐜 ant
🕷️ spider
🦂 scorpion
🐢 turtle
🐍 snake
🦎 lizard
🐙 octopus
🦑 squid
🦐 shrimp
🦞 lobster
🦀 crab
🐡 blowfish
🐠 tropical_fish
🐟 fish
🐬 dolphin
🐳 whale
🦈 shark
🐊 crocodile
🦖 t_rex
🦕 sauropod
🐉 dragon
🐲 dragon_face
🐘 elephant
🦒 giraffe
🐪 dromedary_camel
🦘 kangaroo
🐑 sheep
🐐 goat
🦌 deer
🐕 dog2
🐈 cat2
🐈‍⬛ black_cat
🦚 peacock
🦜 parrot
🦢 swan
🦥 sloth
🦦 otter
🦔 hedgehog
🐾 feet paw_prints
🐓 rooster
🦃 turkey
🐀 rat
🐿️ chipmunk
🌹 rose
🥀 wilted_rose wilted_flower
🌷 tulip
🌸 cherry_blossom
🌺 hibiscus
🌻 sunflower
🌼 blossom
💐 bouquet
🍀 four_leaf_clover
🌿 herb
🍃 leaves
🍂 fallen_leaf
🍁 maple_leaf
🌵 cactus
🌴 palm_tree
🌲 evergreen_tree
🎄 christmas_tree
🍄 mushroom
🌍 earth_africa
🌎 earth_americas
🌏 earth_asia
🌙 crescent_moon
🌚 new_moon_with_face
🌝 full_moon_with_face
🌞 sun_with_face
☀️ sunny
🌈 rainbow
☁️ cloud
🌧️ cloud_rain
⛈️ thunder_cloud_rain
❄️ snowflake
⛄ snowman
🌊 ocean
💧 droplet
☔ umbrella
🌪️ cloud_tornado
🌋 volcano
☄️ comet
🪐 ringed_planet
🍕 pizza
🍔 hamburger
🍟 fries
🌭 hotdog
🌮 taco
🌯 burrito
🥪 sandwich
🍝 spaghetti
🍜 ramen
🍲 stew
🍛 curry
🍣 sushi
🍚 rice
🥟 dumpling
🍗 poultry_leg
🍖 meat_on_bone
🥩 cut_of_meat
🥓 bacon
🍳 cooking
🥚 egg
🧀 cheese
🍞 bread
🥐 croissant
🥨 pretzel
🥞 pancakes
🧇 waffle
🥗 salad
🍦 icecream
🍨 ice_cream
🍩 doughnut
🍪 cookie
🎂 birthday
🍰 cake
🧁 cupcake
🍫 chocolate_bar
🍬 candy
🍭 lollipop
🍎 apple
🍌 banana
🍉 watermelon
🍇 grapes
🍓 strawberry
🍒 cherries
🍑 peach
🥭 mango
🍍 pineapple
🥥 coconut
🥑 avocado
🍆 eggplant
🥕 carrot
🌽 corn
🌶️ hot_pepper
🥔 potato
🧄 garlic
🧅 onion
🥜 peanuts
🍋 lemon
🍊 tangerine
☕ coffee
🍵 tea
🧋 bubble_tea
🥤 cup_with_straw
🧃 beverage_box
🥛 milk
🍺 beer
🍻 beers
🥂 champagne_glass
🍾 champagne
🍷 wine_glass
🥃 tumbler_glass
🍸 cocktail
🍹 tropical_drink
🧂 salt
🍽️ fork_knife_plate
🥄 spoon
🧊 ice_cube
⚽ soccer
🏀 basketball
🏈 football
🏏 cricket_game
🎾 tennis
🏐 volleyball
🏓 ping_pong
🏸 badminton
🥊 boxing_glove
🏆 trophy
🥇 first_place
🥈 second_place
🥉 third_place
🏅 medal
🎮 video_game
🕹️ joystick
🎲 game_die
🎯 dart
🎳 bowling
♟️ chess_pawn
🧩 jigsaw
🎨 art
📱 mobile_phone iphone
💻 computer
🖥️ desktop
⌨️ keyboard
📷 camera
📸 camera_with_flash
🔋 battery
🪫 low_battery
🔌 electric_plug
💡 bulb
🔦 flashlight
🕯️ candle
💸 money_with_wings
💵 dollar
💰 moneybag
💳 credit_card
💎 gem
🔧 wrench
🔨 hammer
🔫 gun
💣 bomb
🔪 knife
🗡️ dagger
⚔️ crossed_swords
🛡️ shield
🚬 smoking
⚰️ coffin
🔮 crystal_ball
💊 pill
💉 syringe
🦠 microbe
🧻 roll_of_paper
🚽 toilet
🚿 shower
🛌 sleeping_accommodation
🛏️ bed
🛋️ couch
🚪 door
🔑 key
🔒 lock
🔓 unlock
🎁 gift
🎈 balloon
🧸 teddy_bear
📦 package
✉️ envelope
📚 books
📖 book
📝 pencil memo
📌 pushpin
📎 paperclip
✂️ scissors
🔍 mag
⏰ alarm_clock
⏳ hourglass_flowing_sand
⌛ hourglass
⌚ watch
📅 date
🗑️ wastebasket
🔔 bell
🔕 no_bell
👓 eyeglasses
🕶️ dark_sunglasses
🎩 tophat
🧢 billed_cap
👗 dress
👟 athletic_shoe
👠 high_heel
💄 lipstick
💍 ring
🚗 red_car
🚕 taxi
🚌 bus
🏎️ race_car
🚓 police_car
🚑 ambulance
🚒 fire_engine
🚲 bike
🏍️ motorcycle
✈️ airplane
🚀 rocket
🛸 flying_saucer
🚁 helicopter
🚢 ship
⛵ sailboat
⚓ anchor
🗿 moyai moai
🏠 house
🏰 european_castle
🏥 hospital
🏫 school
🏖️ beach
🏝️ island
🏔️ mountain_snow
🏕️ camping
🌃 night_with_stars
🌆 city_dusk
🌅 sunrise
🎆 fireworks
🎇 sparkler
🎢 roller_coaster
🎡 ferris_wheel
🎪 circus_tent
🗽 statue_of_liberty
`;

export interface Emoji {
  emoji: string;
  /** The first is the one shown, unless another one was asked for. */
  names: string[];
}

export const EMOJIS: readonly Emoji[] = NAMES.trim().split('\n').map((line) => {
  const [emoji, ...names] = line.split(' ');
  return { emoji: emoji!, names };
});

const BY_NAME = new Map(EMOJIS.flatMap((e) => e.names.map((n): [string, string] => [n, e.emoji])));

/** Every ":name:" that is one, as its emoji. The rest stays as it was written, and so do times (1:100:20). */
export function emojify(text: string): string {
  let out = '';
  let from = 0;
  const code = /(?<!\d):([\w+-]+):/g;
  for (let m = code.exec(text); m; m = code.exec(text)) {
    const emoji = BY_NAME.get(m[1]!.toLowerCase());
    if (emoji) {
      out += text.slice(from, m.index) + emoji;
      from = code.lastIndex;
    } else code.lastIndex--; // its second colon may begin the next one
  }
  return out + text.slice(from);
}

/** As many as fit on one line with the chosen one's name. */
export const SUGGESTIONS = 5;

export interface Suggested {
  emoji: string;
  name: string;
}

/** What is being written just before the cursor: ":so" and where it begins. From two letters on, so that ":)" and ":D" are left alone. */
export function emojiQuery(before: string): { at: number; query: string } | null {
  const m = /(?<![\w:]):([\w+-]{2,})$/.exec(before);
  return m ? { at: m.index, query: m[1]!.toLowerCase() } : null;
}

/** The name itself, then names that begin with it, then a later word that does, then, from three letters on, any that have it inside. */
export function suggest(query: string, most = SUGGESTIONS): Suggested[] {
  const rank = (name: string) => (name === query ? 0 : name.startsWith(query) ? 1 : name.includes(`_${query}`) ? 2 : query.length > 2 && name.includes(query) ? 3 : 4);
  return EMOJIS.map(({ emoji, names }) => {
    const name = names.reduce((best, n) => (rank(n) < rank(best) ? n : best));
    return { emoji, name, rank: rank(name) };
  }).filter((e) => e.rank < 4).sort((a, b) => a.rank - b.rank).slice(0, most).map(({ emoji, name }) => ({ emoji, name }));
}
