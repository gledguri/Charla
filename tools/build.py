#!/usr/bin/env python3
"""Build the data files Charla's web page reads.

    python3 tools/build.py              # rebuild from what is already translated
    python3 tools/build.py --translate  # also ask Claude for new words / lines

Reads
    audio/<id>/<id>_timing.json   when each line is spoken (from your audio pipeline)
    video/<id>.mp4                the video for that conversation
    data/words.tsv                every word: lemma, part of speech, English  (hand-editable)
    data/verbs_en.tsv             English for every verb infinitive          (hand-editable)
    data/translations/<id>.json   English for every line                     (hand-editable)
    data/video_offsets.json       optional: seconds of title card before line 1, per id

Writes
    data/conversations.json       the list of conversations the page shows
    data/lexicon.json             word -> lemma, part of speech, English, verb form
    data/verbs.json               infinitive -> English + conjugation tables

With --translate, words and lines that have no English yet are sent to Claude
(claude-opus-5-5) and the answers are appended to the hand-editable files above,
so each word is only ever translated once. Credentials: `ant auth login`, or set
ANTHROPIC_API_KEY. Without --translate the build never calls an API.

Needs: pip install verbecc   (and pip install anthropic for --translate)
"""
import argparse
import glob
import json
import os
import re
import sys
import unicodedata

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
DEFAULT_VIDEO_OFFSET = 3.5  # 02_make_cartoon_video.py puts a 3.5 s title card first
MODEL = "claude-opus-5-5"

WORD_RE = re.compile(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+")
PERSONS = ["yo", "tú", "él", "nosotros", "vosotros", "ellos"]
# (key in verbs.json, verbecc mood, verbecc tense)
TENSES = [
    ("present", "indicativo", "presente"),
    ("preterite", "indicativo", "pretérito-perfecto-simple"),
    ("imperfect", "indicativo", "pretérito-imperfecto"),
    ("future", "indicativo", "futuro"),
    ("conditional", "condicional", "presente"),
    ("present_perfect", "indicativo", "pretérito-perfecto-compuesto"),
    ("pluperfect", "indicativo", "pretérito-pluscuamperfecto"),
    ("subjunctive", "subjuntivo", "presente"),
    ("past_subjunctive", "subjuntivo", "pretérito-imperfecto-1"),
]
TENSE_LABEL = {
    "present": "present", "preterite": "preterite (past)", "imperfect": "imperfect (past)",
    "future": "future", "conditional": "conditional", "present_perfect": "present perfect",
    "pluperfect": "pluperfect", "subjunctive": "present subjunctive",
    "past_subjunctive": "past subjunctive", "imperative": "imperative",
}
PERSON_LABEL = {"yo": "yo", "tú": "tú", "él": "él / ella", "nosotros": "nosotros",
                "vosotros": "vosotros", "ellos": "ellos / ellas", "usted": "usted",
                "ustedes": "ustedes"}
CLITICS = ["me", "te", "se", "nos", "os", "lo", "la", "los", "las", "le", "les"]


# ------------------------------------------------------------------ helpers
def read_tsv(path):
    rows = []
    if not os.path.exists(path):
        return rows
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.rstrip("\n")
            if not line.strip() or line.startswith("#"):
                continue
            rows.append(line.split("\t"))
    return rows


def append_tsv(path, rows):
    with open(path, "a", encoding="utf-8") as f:
        for r in rows:
            f.write("\t".join(x.replace("\t", " ").replace("\n", " ") for x in r) + "\n")


def write_json(path, obj, compact=False):
    with open(path, "w", encoding="utf-8") as f:
        if compact:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(obj, f, ensure_ascii=False, indent=1)
        f.write("\n")


def strip_accents(s):
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")


def rel(path):
    return os.path.relpath(path, ROOT).replace(os.sep, "/")


# ------------------------------------------------------------------ conversations
def find_conversations():
    offsets = {}
    off_path = os.path.join(DATA, "video_offsets.json")
    if os.path.exists(off_path):
        offsets = json.load(open(off_path, encoding="utf-8"))
    convs = []
    for timing in sorted(glob.glob(os.path.join(ROOT, "audio", "*", "*_timing.json"))):
        cid = os.path.basename(timing)[: -len("_timing.json")]
        t = json.load(open(timing, encoding="utf-8"))
        folder = os.path.dirname(timing)
        video = os.path.join(ROOT, "video", cid + ".mp4")
        audio = os.path.join(folder, cid + ".mp3")
        script = os.path.join(ROOT, "script", cid + ".md")
        convs.append({
            "id": cid,
            "number": (re.match(r"\d+", cid) or [None])[0],
            "title": t.get("title", cid),
            "speakers": t.get("speakers", []),
            "duration": round(t.get("duration", 0), 2),
            "lines": len(t["lines"]),
            "timing": rel(timing),
            "video": rel(video) if os.path.exists(video) else None,
            "audio": rel(audio) if os.path.exists(audio) else None,
            "script": rel(script) if os.path.exists(script) else None,
            "video_bytes": os.path.getsize(video) if os.path.exists(video) else 0,
            "audio_bytes": os.path.getsize(audio) if os.path.exists(audio) else 0,
            "translation": f"data/translations/{cid}.json",
            "video_offset": offsets.get(cid, DEFAULT_VIDEO_OFFSET),
            "_lines": t["lines"],
        })
    return convs


# ------------------------------------------------------------------ Claude (only with --translate)
def claude_json(prompt, schema, max_tokens=32000):
    try:
        import anthropic
    except ImportError:
        sys.exit("--translate needs the Anthropic SDK: pip install anthropic")
    client = anthropic.Anthropic()  # ANTHROPIC_API_KEY or an `ant auth login` profile
    with client.beta.messages.stream(
        model=MODEL,
        max_tokens=max_tokens,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "medium", "format": {"type": "json_schema", "schema": schema}},
        messages=[{"role": "user", "content": prompt}],
    ) as stream:
        msg = stream.get_final_message()
    if msg.stop_reason == "refusal":
        raise RuntimeError("Claude declined this batch")
    if msg.stop_reason == "max_tokens":
        raise RuntimeError("answer was cut off; try a smaller batch")
    text = next(b.text for b in msg.content if b.type == "text")
    return json.loads(text)


WORD_SCHEMA = {
    "type": "object",
    "properties": {"words": {"type": "array", "items": {
        "type": "object",
        "properties": {
            "word": {"type": "string"},
            "lemma": {"type": "string"},
            "pos": {"type": "string", "enum": ["verb", "noun", "adj", "adv", "prep", "conj", "pron",
                                               "det", "num", "interj", "name", "contr"]},
            "english": {"type": "string"},
            "gender": {"type": "string", "enum": ["", "m", "f"]},
        },
        "required": ["word", "lemma", "pos", "english", "gender"],
        "additionalProperties": False,
    }}},
    "required": ["words"],
    "additionalProperties": False,
}


def translate_words(missing):
    """missing: list of (word, example sentence). Returns rows for words.tsv."""
    rows = []
    items = list(missing)
    for i in range(0, len(items), 120):
        batch = items[i:i + 120]
        listing = "\n".join(f"- {w} :: {ctx}" for w, ctx in batch)
        prompt = (
            "You are building a Spanish-to-English learner's dictionary for Spanish from Spain.\n"
            "For each Spanish word below (lowercase, shown with one sentence it appears in), give:\n"
            "- lemma: the dictionary form. Verbs: the infinitive; use the pronominal infinitive "
            "(quedarse, darse) when the word is used pronominally. Nouns/adjectives: masculine singular.\n"
            "- pos: one of verb, noun, adj, adv, prep, conj, pron, det, num, interj, name, contr.\n"
            "- english: a short gloss as used in that sentence. Verbs: translate the conjugated form "
            "with its subject (e.g. decidí -> 'I decided'). Add a common fixed expression after ';' "
            "when the word is part of one (e.g. 'cuenta' -> 'account; darse cuenta = to realize').\n"
            "- gender: 'm' or 'f' for nouns and gendered adjectives/determiners, otherwise ''.\n"
            "Return every word exactly as given.\n\n" + listing)
        print(f"  asking Claude about {len(batch)} words…")
        for w in claude_json(prompt, WORD_SCHEMA)["words"]:
            rows.append([w["word"].lower(), w["lemma"], w["pos"], w["english"], w["gender"]])
    return rows


VERB_SCHEMA = {
    "type": "object",
    "properties": {"verbs": {"type": "array", "items": {
        "type": "object",
        "properties": {"infinitive": {"type": "string"}, "english": {"type": "string"}},
        "required": ["infinitive", "english"], "additionalProperties": False}}},
    "required": ["verbs"], "additionalProperties": False,
}


def translate_verbs(infinitives):
    prompt = ("Give a short English meaning for each Spanish infinitive, starting with 'to' "
              "(e.g. decidir -> 'to decide'; darse -> 'darse cuenta = to realize').\n"
              + "\n".join(infinitives))
    print(f"  asking Claude about {len(infinitives)} verbs…")
    return [[v["infinitive"], v["english"]] for v in claude_json(prompt, VERB_SCHEMA)["verbs"]]


LINE_SCHEMA = {
    "type": "object",
    "properties": {"lines": {"type": "array", "items": {
        "type": "object",
        "properties": {"index": {"type": "integer"}, "english": {"type": "string"}},
        "required": ["index", "english"], "additionalProperties": False}}},
    "required": ["lines"], "additionalProperties": False,
}


def translate_lines(title, lines):
    listing = "\n".join(f"{l['index']}. [{l['speaker']}] {l['text']}" for l in lines)
    prompt = (f"Translate these lines of the Spanish conversation \"{title}\" into natural English "
              "for a language learner. Keep the meaning close to the Spanish; don't add or drop ideas. "
              "Return one item per line with its index.\n\n" + listing)
    print(f"  asking Claude to translate {len(lines)} lines of {title}…")
    return {str(l["index"]): l["english"] for l in claude_json(prompt, LINE_SCHEMA)["lines"]}


# ------------------------------------------------------------------ conjugation
_cg = None


def conjugator():
    global _cg
    if _cg is None:
        import logging
        try:
            from verbecc import CompleteConjugator
        except ImportError:
            sys.exit("Needs the verbecc conjugator: pip install verbecc")
        logging.getLogger("verbecc").setLevel(logging.ERROR)
        _cg = CompleteConjugator(lang="es")
    return _cg


def raw_conjugation(inf):
    cg = conjugator()
    try:
        return json.loads(cg.conjugate(inf).to_json()), False
    except Exception:
        # verbecc crashes on a few regular verbs (pasar, resultar): borrow a regular model verb
        base = inf[:-2] if inf.endswith("se") else inf
        model = {"ar": "hablar", "er": "comer", "ir": "vivir"}.get(base[-2:])
        if not model:
            raise
        m_inf = model + ("se" if inf.endswith("se") else "")
        text = cg.conjugate(m_inf).to_json().replace(model[:-2], base[:-2])
        return json.loads(text), True


def drop_subject(form, pr):
    return form[len(pr) + 1:] if form.startswith(pr + " ") else form


def build_verb(inf, english):
    raw, borrowed = raw_conjugation(inf)
    moods = raw["moods"]
    out = {"en": english, "tenses": {}}
    for key, mood, tense in TENSES:
        entries = {e["pr"]: e["c"][0] for e in moods[mood][tense]}
        out["tenses"][key] = [drop_subject(entries[p], p) for p in PERSONS]
    imp = {}
    for e in moods["imperativo"]["afirmativo"]:
        toks = e["c"][0].split(" ")
        if len(toks) > 1 and toks[-1] in ("tú", "él", "ella", "usted", "nosotros", "vosotros", "ellos", "ustedes"):
            toks = toks[:-1]  # verbecc writes "cuida tú"; the pronoun is not part of the command
        imp[e["pr"]] = " ".join(toks)
    out["imperative"] = {p: imp[p] for p in ("tú", "usted", "nosotros", "vosotros", "ustedes") if p in imp}
    if inf.endswith("se"):
        out["reflexive"] = True  # commands take the pronoun on the end: cuida + te = cuídate
    if inf == "haber":
        out["tenses"]["present"][2] = "ha"  # "hay" (there is/are) is the impersonal form
        out["note"] = "As a helper verb: he, has, ha… + participle (he decidido = I have decided). On its own, hay = there is / there are."
    out["gerund"] = moods["gerundio"]["gerundio"][0]["c"][0]
    out["participle"] = moods["participo"]["participo"][0]["c"][0]
    if raw["verb"].get("predicted") or borrowed:
        out["guessed"] = True
    return out


def verb_forms(verb):
    """Map every bare form of a verb to the tense/person labels it can be."""
    forms = {}

    def add(form, label):
        tokens = form.lower().split(" ")
        if len(tokens) == 2 and tokens[0] in ("me", "te", "se", "nos", "os"):
            tokens = tokens[1:]  # "me puse" -> "puse" (the pronoun is a separate word)
        if len(tokens) != 1:
            return  # compound tenses ("he decidido") never match a single word
        labels = forms.setdefault(tokens[0], [])
        if label not in labels:
            labels.append(label)

    for key, forms6 in verb["tenses"].items():
        for p, form in zip(PERSONS, forms6):
            add(form, f"{TENSE_LABEL[key]} · {PERSON_LABEL[p]}")
    for p, form in verb.get("imperative", {}).items():
        add(form, f"imperative · {PERSON_LABEL[p]}")
    forms.setdefault(verb["gerund"], []).append("gerund (-ing)")
    forms.setdefault(verb["participle"], []).append("past participle")
    return forms


def describe_form(word, lemma, verb):
    if word == lemma or (lemma.endswith("se") and word == lemma[:-2]):
        return ["infinitive"]
    if lemma == "haber" and word == "hay":
        return ["present · impersonal (there is / there are)"]
    labels = verb_forms(verb).get(word)
    if labels:
        return labels
    part = verb["participle"]
    if part.endswith("o") and word in (part[:-1] + "a", part + "s", part[:-1] + "as"):
        return ["past participle"]
    # infinitive / gerund / imperative with pronouns attached: tomarte, explicarlo, señalándola
    plain = strip_accents(word)
    inf = lemma[:-2] if lemma.endswith("se") else lemma
    for c1 in CLITICS:
        for c2 in [""] + CLITICS:
            tail = c1 + c2
            if not plain.endswith(tail) or len(plain) <= len(tail) + 2:
                continue
            stem = plain[: -len(tail)]
            if stem == strip_accents(inf):
                return [f"infinitive + {c1}{(' + ' + c2) if c2 else ''}"]
            if stem == strip_accents(verb["gerund"]):
                return [f"gerund (-ing) + {c1}{(' + ' + c2) if c2 else ''}"]
            for p, f in verb.get("imperative", {}).items():
                if stem == strip_accents(f.split(" ")[-1]):
                    return [f"imperative · {PERSON_LABEL[p]} + {c1}"]
    return []


# ------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--translate", action="store_true", help="ask Claude for missing words and lines")
    args = ap.parse_args()

    convs = find_conversations()
    if not convs:
        sys.exit("No conversations found: expected audio/<id>/<id>_timing.json")
    os.makedirs(os.path.join(DATA, "translations"), exist_ok=True)

    # line translations
    for c in convs:
        path = os.path.join(ROOT, c["translation"])
        tr = json.load(open(path, encoding="utf-8")) if os.path.exists(path) else {"title": "", "lines": {}}
        todo = [l for l in c["_lines"] if str(l["index"]) not in tr["lines"]]
        if todo and args.translate:
            tr["lines"].update(translate_lines(c["title"], todo))
            write_json(path, tr)
        elif todo:
            print(f"  {c['id']}: {len(todo)} lines without English (run with --translate)")
        c["title_en"] = tr.get("title", "")

    # words
    words_path = os.path.join(DATA, "words.tsv")
    rows = read_tsv(words_path)
    known = {r[0] for r in rows}
    context = {}
    for c in convs:
        for l in c["_lines"]:
            for w in WORD_RE.findall(l["text"]):
                context.setdefault(w.lower(), l["text"])
    missing = [(w, context[w]) for w in sorted(context) if w not in known]
    if missing and args.translate:
        new = translate_words(missing)
        append_tsv(words_path, new)
        rows += new
    elif missing:
        print(f"  {len(missing)} words not in data/words.tsv (run with --translate): "
              + ", ".join(w for w, _ in missing[:15]) + (" …" if len(missing) > 15 else ""))

    # verbs
    verbs_en_path = os.path.join(DATA, "verbs_en.tsv")
    verbs_en = {r[0]: r[1] for r in read_tsv(verbs_en_path) if len(r) > 1}
    infinitives = sorted({r[1] for r in rows if len(r) > 2 and r[2] == "verb"})
    no_en = [v for v in infinitives if v not in verbs_en]
    if no_en and args.translate:
        new = translate_verbs(no_en)
        append_tsv(verbs_en_path, new)
        verbs_en.update(dict(new))
    verbs, failed = {}, []
    for inf in infinitives:
        try:
            verbs[inf] = build_verb(inf, verbs_en.get(inf, ""))
        except Exception as e:  # noqa: BLE001 - report and keep building
            failed.append(f"{inf} ({e})")
    if failed:
        print("  could not conjugate: " + ", ".join(failed))

    # lexicon
    lexicon = {}
    unknown_forms = []
    for r in rows:
        r = (r + ["", "", "", "", ""])[:5]
        word, lemma, pos, en, gender = r
        entry = {"l": lemma, "p": pos, "en": en}
        if gender:
            entry["g"] = gender
        if pos == "verb" and lemma in verbs:
            f = describe_form(word, lemma, verbs[lemma])
            if f:
                entry["f"] = f
            else:
                unknown_forms.append(word)
        lexicon[word] = entry
    if unknown_forms:
        print(f"  {len(unknown_forms)} verb forms without a tense label: " + ", ".join(unknown_forms[:20]))

    write_json(os.path.join(DATA, "lexicon.json"), lexicon, compact=True)
    write_json(os.path.join(DATA, "verbs.json"), verbs, compact=True)
    manifest = [{k: v for k, v in c.items() if not k.startswith("_")} for c in convs]
    write_json(os.path.join(DATA, "conversations.json"), manifest)
    print(f"Built {len(manifest)} conversations, {len(lexicon)} words, {len(verbs)} verbs.")


if __name__ == "__main__":
    main()
