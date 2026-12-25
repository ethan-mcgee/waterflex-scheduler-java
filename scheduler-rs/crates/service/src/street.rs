//! Street lines in one spelling, so that two ways to write the same address compare equal.
//!
//! The tables are those of USPS Publication 28, as retrieved in September and October 2026: appendix C1 for the endings of
//! street names and appendix C2 for units. The portal compares addresses by the same rules, in
//! `web/lib/streetNormalization.ts`.

use std::collections::HashMap;
use std::sync::LazyLock;

/// Endings of street names. Each entry is the standard abbreviation with the spellings that stand for it.
const SUFFIXES: &str = "\
    aly alley allee ally, anx anex annex annx, arc arcade, ave avenue av aven avenu avn avnue, byu bayou bayoo, bch \
    beach, bnd bend, blf bluff bluf, blfs bluffs, btm bottom bot bottm, blvd boulevard boul boulv, br branch brnch, \
    brg bridge brdge, brk brook, brks brooks, bg burg, bgs burgs, byp bypass bypa bypas byps, cp camp cmp, cyn \
    canyon canyn cnyn, cpe cape, cswy causeway causwa, ctr center cen cent centr centre cnter cntr, ctrs centers, \
    cir circle circ circl crcl crcle, cirs circles, clf cliff, clfs cliffs, clb club, cmn common, cmns commons, cor \
    corner, cors corners, crse course, ct court, cts courts, cv cove, cvs coves, crk creek, cres crescent crsent \
    crsnt, crst crest, xing crossing crssng, xrd crossroad, xrds crossroads, curv curve, dl dale, dm dam, dv divide \
    div dvd, dr drive driv drv, drs drives, est estate, ests estates, expy expressway exp expr express expw, ext \
    extension extn extnsn, exts extensions, fall, fls falls, fry ferry frry, fld field, flds fields, flt flat, flts \
    flats, frd ford, frds fords, frst forest forests, frg forge forg, frgs forges, frk fork, frks forks, ft fort \
    frt, fwy freeway freewy frway frwy, gdn garden gardn grden grdn, gdns gardens grdns, gtwy gateway gatewy gatway \
    gtway, gln glen, glns glens, grn green, grns greens, grv grove grov, grvs groves, hbr harbor harb harbr hrbor, \
    hbrs harbors, hvn haven, hts heights ht, hwy highway highwy hiway hiwy hway, hl hill, hls hills, holw hollow \
    hllw hollows holws, inlt inlet, is island islnd, iss islands islnds, isle isles, jct junction jction jctn junctn \
    juncton, jcts junctions jctns, ky key, kys keys, knl knoll knol, knls knolls, lk lake, lks lakes, land, lndg \
    landing lndng, ln lane, lgt light, lgts lights, lf loaf, lck lock, lcks locks, ldg lodge ldge lodg, loop loops, \
    mall, mnr manor, mnrs manors, mdw meadow, mdws meadows medows, mews, ml mill, mls mills, msn mission missn mssn, \
    mtwy motorway, mt mount mnt, mtn mountain mntain mntn mountin mtin, mtns mountains mntns, nck neck, orch orchard \
    orchrd, oval ovl, opas overpass, park parks prk, pkwy parkway parkways parkwy pkway pkwys pky, pass, psge \
    passage, path paths, pike pikes, pne pine, pnes pines, pl place, pln plain, plns plains, plz plaza plza, pt \
    point, pts points, prt port, prts ports, pr prairie prr, radl radial rad radiel, ramp, rnch ranch ranches rnchs, \
    rpd rapid, rpds rapids, rst rest, rdg ridge rdge, rdgs ridges, riv river rivr rvr, rd road, rds roads, rte \
    route, row, rue, run, shl shoal, shls shoals, shr shore shoar, shrs shores shoars, skwy skyway, spg spring spng \
    sprng, spgs springs spngs sprngs, spur spurs, sq square sqr sqre squ, sqs squares sqrs, sta station statn stn, \
    stra stravenue strav straven stravn strvn strvnue, strm stream streme, st street str strt, sts streets, smt \
    summit sumit sumitt, ter terrace terr, trwy throughway, trce trace traces, trak track tracks trk trks, trfy \
    trafficway, trl trail trails trls, trlr trailer trlrs, tunl tunnel tunel tunls tunnels tunnl, tpke turnpike \
    trnpk turnpk, upas underpass, un union, uns unions, vly valley vally vlly, vlys valleys, via viaduct vdct \
    viadct, vw view, vws views, vlg village vill villag villg villiage, vlgs villages, vl ville, vis vista vist vst \
    vsta, walk walks, wall, way wy, ways, wl well, wls wells";

const DIRECTIONS: [(&str, &str); 8] = [
    ("n", "north"),
    ("s", "south"),
    ("e", "east"),
    ("w", "west"),
    ("ne", "northeast"),
    ("nw", "northwest"),
    ("se", "southeast"),
    ("sw", "southwest"),
];

const ONES: [&str; 19] = [
    "first",
    "second",
    "third",
    "fourth",
    "fifth",
    "sixth",
    "seventh",
    "eighth",
    "ninth",
    "tenth",
    "eleventh",
    "twelfth",
    "thirteenth",
    "fourteenth",
    "fifteenth",
    "sixteenth",
    "seventeenth",
    "eighteenth",
    "nineteenth",
];
const TENS: [(&str, &str); 8] = [
    ("twenty", "twentieth"),
    ("thirty", "thirtieth"),
    ("forty", "fortieth"),
    ("fifty", "fiftieth"),
    ("sixty", "sixtieth"),
    ("seventy", "seventieth"),
    ("eighty", "eightieth"),
    ("ninety", "ninetieth"),
];

const HIGHWAYS: [&str; 6] = ["highway", "highwy", "hiway", "hiwy", "hway", "hwy"];

/// Units that have a number or a letter behind them, and units that stand alone.
const NUMBERED_UNITS: &str = "apartment apt building bldg department dept floor fl hangar hanger hngr key lot pier room \
    rm slip space spc stop suite ste trailer trlr unit";
const LONE_UNITS: &str = "basement bsmt front frnt lobby lbby lower lowr office ofc penthouse ph rear side upper uppr";

/// A street in its one spelling: lowercase, the first and last direction and the ending abbreviated, numbered streets in
/// digits, and one form for each kind of highway. "North Seventy-Second Street" and "N. 72nd St" are both "n 72nd st".
#[must_use]
pub fn normal(street: &str) -> String {
    static ENDINGS: LazyLock<HashMap<&str, &str>> = LazyLock::new(|| {
        let entries = SUFFIXES.split(", ").filter_map(|entry| Some((entry.split(' ').next()?, entry)));
        entries.flat_map(|(standard, entry)| entry.split(' ').map(move |spelling| (spelling, standard))).collect()
    });
    let direction = |word: &str| DIRECTIONS.iter().find(|(short, long)| *short == word || *long == word);
    let street = street.to_lowercase().replace('.', "").replace('-', " ");
    let mut words = routes(&ordinals(&street.split_ascii_whitespace().collect::<Vec<_>>()));
    let (mut first, mut last) = (0, words.len().saturating_sub(1));
    if first < last
        && let Some((short, _)) = direction(&words[first])
    {
        words[first] = (*short).into();
        first += 1;
    }
    if first < last
        && let Some((short, _)) = direction(&words[last])
    {
        words[last] = (*short).into();
        last -= 1;
    }
    if first < last {
        // A name can begin with a saint, and "St" at its beginning is never a street.
        match words[first].as_str() {
            "saint" => words[first] = "st".into(),
            "sainte" => words[first] = "ste".into(),
            _ => {}
        }
        if let Some(standard) = ENDINGS.get(words[last].as_str()) {
            words[last] = (*standard).into();
        }
    }
    words.join(" ")
}

/// Numbers in words as digits, up to ninety-ninth.
fn ordinals(words: &[&str]) -> Vec<String> {
    let place = |found: Option<usize>, first: usize, step: usize| found.map(|index| first + step * index);
    let ones = |word: &str| place(ONES.iter().position(|one| *one == word), 1, 1);
    let tens = |word: &str| place(TENS.iter().position(|(ten, _)| *ten == word), 20, 10);
    let tenth = |word: &str| place(TENS.iter().position(|(_, tenth)| *tenth == word), 20, 10);
    let ordinal = |number: usize| {
        let ending = match (number % 100, number % 10) {
            (11..=13, _) => "th",
            (_, 1) => "st",
            (_, 2) => "nd",
            (_, 3) => "rd",
            _ => "th",
        };
        format!("{number}{ending}")
    };
    let (mut result, mut rest) = (Vec::with_capacity(words.len()), words);
    while let [word, after @ ..] = rest {
        rest = after;
        let next = after.first().and_then(|next| ones(next)).filter(|one| *one < 10);
        result.push(match (tens(word), next) {
            (Some(ten), Some(one)) => {
                rest = &after[1..];
                ordinal(ten + one)
            }
            _ => ones(word).or_else(|| tenth(word)).map_or_else(|| (*word).into(), ordinal),
        });
    }
    result
}

/// Highways in one form: "us hwy 6", "co rd 12", "i 80". A state's prefix as in "N-6" stays, because an N is a direction
/// too.
fn routes(words: &[String]) -> Vec<String> {
    let number = |word: &String| {
        let digits = word.strip_suffix(|last: char| last.is_ascii_lowercase()).unwrap_or(word);
        !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit())
    };
    let highway = |word: &String| HIGHWAYS.contains(&word.as_str());
    let (mut result, mut rest) = (Vec::with_capacity(words.len() + 1), words);
    while let [word, after @ ..] = rest {
        let (name, taken): (&[&str], usize) = match (word.as_str(), after) {
            ("us", [route, ..]) if number(route) => (&["us", "hwy"], 1),
            ("us", [kind, route, ..]) if (highway(kind) || kind == "route" || kind == "rte") && number(route) => {
                (&["us", "hwy"], 2)
            }
            ("interstate" | "i", [route, ..]) if number(route) => (&["i"], 1),
            ("cr", [route, ..]) if number(route) => (&["co", "rd"], 1),
            ("county" | "co", [kind, route, ..]) if (kind == "road" || kind == "rd") && number(route) => {
                (&["co", "rd"], 2)
            }
            _ if highway(word) => (&["hwy"], 0),
            (word, _) => (&[word], 0),
        };
        result.extend(name.iter().map(|name| (*name).to_owned()));
        // The number of the route is the last word taken.
        result.extend(taken.checked_sub(1).map(|last| after[last].clone()));
        rest = &after[taken..];
    }
    result
}

/// A street line as its house number, if it begins with one, and its street without a unit behind it. Only what follows
/// two words can be a unit, so "Front St" and "Key West Dr" keep their names.
#[must_use]
pub fn split(line: &str) -> (Option<String>, String) {
    let (house, street) = house(line).map_or((None, line), |(house, street)| (Some(house), street));
    let words: Vec<&str> = street.split_ascii_whitespace().collect();
    let plain = |word: &str| word.to_lowercase().replace('.', "");
    let listed = |units: &str, word: &str| units.split(' ').any(|unit| unit == plain(word));
    let end = match (words.iter().skip(2).position(|word| word.starts_with('#')), &words[..]) {
        (Some(after), _) => 2 + after,
        (None, [_, _, .., unit, name]) if listed(NUMBERED_UNITS, unit) && names_unit(&plain(name)) => words.len() - 2,
        (None, [_, _, .., unit]) if listed(LONE_UNITS, unit) => words.len() - 1,
        _ => words.len(),
    };
    let street = words[..end].join(" ");
    (house, street.strip_suffix(',').unwrap_or(&street).into())
}

/// Whether this is the number or letter of a unit, such as "4", "b" or "b-2".
fn names_unit(text: &str) -> bool {
    let parts = || text.split('-');
    parts().count() <= 2
        && parts().all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric()))
}

/// The house number that a line begins with, and the rest of the line: "123", "12b" or "123-125", perhaps with a half.
fn house(line: &str) -> Option<(String, &str)> {
    let line = line.trim_ascii_start();
    let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
    let mut end = digits(line);
    let range = line[end..].strip_prefix('-').map_or(0, digits);
    if end > 0 && range > 0 {
        end += 1 + range;
    }
    end += usize::from(end > 0 && line[end..].starts_with(|next: char| next.is_ascii_alphabetic()));
    let (mut number, mut rest) = line.split_at(end);
    let more = |rest: &str| rest.starts_with(|next: char| next.is_ascii_whitespace()) && !rest.trim_ascii().is_empty();
    let mut half = "";
    let written = rest.trim_ascii_start();
    if let Some(after) = written.strip_prefix("1/2").or(written.strip_prefix('½')).filter(|after| more(after)) {
        (half, rest) = ("1/2", after);
    } else if let (Some(whole), Some(after)) = (number.strip_suffix('1'), rest.strip_prefix("/2"))
        && whole.ends_with(|last: char| last.is_ascii_digit())
    {
        // Written without a space, "1231/2" is 123 and a half.
        (number, half, rest) = (whole, "1/2", after);
    }
    let one_line = !rest.trim_ascii_start().contains(['\n', '\r', '\u{85}', '\u{2028}', '\u{2029}']);
    (end > 0 && more(rest) && one_line).then(|| (number.to_ascii_lowercase() + half, rest))
}

/// A house number as [`split`] gives it: without spaces, in lowercase and with a half as "1/2".
#[must_use]
pub fn normal_house(number: &str) -> String {
    number.to_lowercase().replace('½', "1/2").split_ascii_whitespace().collect()
}
