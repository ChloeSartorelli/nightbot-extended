DROP TABLE uwu_settings;

CREATE TABLE uwu_settings (
    community_id TEXT PRIMARY KEY REFERENCES communities (id) ON DELETE CASCADE,
    face_chance INTEGER NOT NULL DEFAULT 25 CHECK (face_chance BETWEEN 0 AND 100),
    action_chance INTEGER NOT NULL DEFAULT 25 CHECK (action_chance BETWEEN 0 AND 100),
    uwu_chance INTEGER NOT NULL DEFAULT 30 CHECK (uwu_chance BETWEEN 0 AND 100),
    min_punctuation INTEGER NOT NULL DEFAULT 1 CHECK (min_punctuation BETWEEN 1 AND 10),
    max_punctuation INTEGER NOT NULL DEFAULT 5 CHECK (max_punctuation BETWEEN 1 AND 10),
    faces TEXT NOT NULL DEFAULT (replace('XD|*:･ﾟ✧*:･ﾟ✧|⁺‧₊˚ ཐི⋆♱⋆ཋྀ ˚₊‧⁺|｡°(°¯᷄◠¯᷅°)°｡|(•́ ᴖ •̀)|.·°՞(¯□¯)՞°·.|ദ്ദി ༎ຶ‿༎ຶ )|(つ╥﹏╥)つ|≽(•⩊ •マ≼|(｡•̀ ⤙ •́ ｡ꐦ)|( ,,⩌`︿`⩌,,)|(づ ᴗ _ᴗ)づ♡|ദ്ദി ˉ͈̀꒳ˉ͈́ )✧|ฅ^>⩊<^ฅ|∘ ∘ ∘ ( °ヮ° )|꧁⎝ 𓆩༺✧༻𓆪 ⎠꧂|.·°՞(ᗒ□ᗕ)՞°·.|₍₍⚞(˶>ᗜ<˶)⚟⁾⁾|(👍🏻ᴗ _ᴗ)👍🏻|(⊙ _ ⊙ )|≽^-⩊-^≼|૮꒰˶ᵔ ᵕ ᵔ˶꒱ა|≽(◉˕ ◉ ≼マ|₍₍⚞(˶ˆᗜˆ˵)⚟⁾⁾|૮(╥﹏╥)ა|(ง ˃ ³ ˂)ว ⁼³₌₃⁼³|OwO|UwU', '|', char(10))),
    actions TEXT NOT NULL DEFAULT (replace('huggles|glomp|shuffles over|leans over|bonks you|teehee|giggles|prods you|smirks smugly|blushes|nuzzles|looks at you|stares at you|looks around suspiciously|sweats|sighs|cries|OwO|UwU', '|', char(10))),
    replacements TEXT NOT NULL DEFAULT (replace('love=wuv|purpose=porpoise|idiot=baka|small=smol|tall=tol|uwu=UwU|owo=OwO|hi=hai|package=pakidge|lol=lulz|whatever=whutevuh|fuck=fuckywucky|shit=poopy|hell=hecky|you=u|your=ur|give=giv|some=sum|something=sumfin|thing=fing|this=dis|these=deez|the=da|now=meow|little=widdwe|hands=hantz|mouth=mouf', '|', char(10))),
    keep_words TEXT NOT NULL DEFAULT (replace('long|longs|log|logs|logged|logging|lop|lops|patty|patties|rank|ranks|ranked|ranking|ranker|lank|lanky', '|', char(10))),
    CHECK (min_punctuation <= max_punctuation)
);
