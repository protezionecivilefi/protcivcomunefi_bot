"""
Anagrafica delle stazioni idrometriche dei bacini fiorentini (SIR Toscana).

Stazioni ordinate da MONTE a VALLE su ogni corso d'acqua:
Arno, Sieve, Mugnone, Ema, Greve.
Nota: al momento SIR Toscana non espone una stazione idrometrica dedicata
sul torrente Terzolle nel feed pubblico stazioni.php?type=idro.
"""

STAZIONI_FIRENZE = [
    # --- Arno: monte -> citta -> valle ---
    {"codice": "TOS01004591", "fiume": "Arno", "nome": "Incisa Valle", "posizione": "monte", "bacino": "Arno", "ordine": 1, "lat": 43.658, "lon": 11.454},
    {"codice": "TOS01004659", "fiume": "Arno", "nome": "Nave di Rosano", "posizione": "monte", "bacino": "Arno", "ordine": 2, "lat": 43.776, "lon": 11.404},
    {"codice": "TOS01004679", "fiume": "Arno", "nome": "Firenze Uffizi", "posizione": "citta", "bacino": "Arno", "ordine": 3, "lat": 43.767, "lon": 11.255},
    {"codice": "TOS01004811", "fiume": "Arno", "nome": "Ponte a Signa", "posizione": "valle", "bacino": "Arno", "ordine": 4, "lat": 43.781, "lon": 11.102},
    {"codice": "TOS01004901", "fiume": "Arno", "nome": "Montelupo", "posizione": "valle", "bacino": "Arno", "ordine": 5, "lat": 43.733, "lon": 11.019},
    # --- Sieve: monte -> confluenza Arno ---
    {"codice": "TOS01004611", "fiume": "Sieve", "nome": "Bilancino", "posizione": "monte", "bacino": "Sieve", "ordine": 1, "lat": 43.978, "lon": 11.278},
    {"codice": "TOS01004621", "fiume": "Sieve", "nome": "S. Piero a Sieve", "posizione": "monte", "bacino": "Sieve", "ordine": 2, "lat": 43.963, "lon": 11.320},
    {"codice": "TOS01004625", "fiume": "Sieve", "nome": "Dicomano", "posizione": "valle", "bacino": "Sieve", "ordine": 3, "lat": 43.891, "lon": 11.524},
    {"codice": "TOS01004641", "fiume": "Sieve", "nome": "Fornacina", "posizione": "valle", "bacino": "Sieve", "ordine": 4, "lat": 43.786, "lon": 11.448},
    # --- Mugnone ---
    {"codice": "TOS01004702", "fiume": "Mugnone", "nome": "Ponte alle Mosse", "posizione": "citta", "bacino": "Mugnone", "ordine": 1, "lat": 43.786, "lon": 11.224},
    # --- Ema ---
    {"codice": "TOS01004725", "fiume": "Ema", "nome": "Strada in Chianti", "posizione": "monte", "bacino": "Ema", "ordine": 1, "lat": 43.655, "lon": 11.318},
    {"codice": "TOS19000704", "fiume": "Ema", "nome": "Grassina", "posizione": "valle", "bacino": "Ema", "ordine": 2, "lat": 43.704, "lon": 11.278},
    {"codice": "TOS03004729", "fiume": "Ema", "nome": "Ponte a Niccheri", "posizione": "citta", "bacino": "Ema", "ordine": 3, "lat": 43.732, "lon": 11.280},
    # --- Greve ---
    {"codice": "TOS01004705", "fiume": "Greve", "nome": "Greve in Chianti", "posizione": "monte", "bacino": "Greve", "ordine": 1, "lat": 43.586, "lon": 11.315},
    {"codice": "TOS01004723", "fiume": "Greve", "nome": "Tavarnuzze", "posizione": "citta", "bacino": "Greve", "ordine": 2, "lat": 43.700, "lon": 11.226},
    {"codice": "TOS01004731", "fiume": "Greve", "nome": "Ponte di Scandicci", "posizione": "valle", "bacino": "Greve", "ordine": 3, "lat": 43.758, "lon": 11.196},
]

# Alias retrocompatibile
STAZIONI_PRATO = STAZIONI_FIRENZE
CODICI_FIRENZE = {s["codice"] for s in STAZIONI_FIRENZE}
CODICI_PRATO = CODICI_FIRENZE


def meta(codice: str) -> dict | None:
    for s in STAZIONI_FIRENZE:
        if s["codice"] == codice:
            return s
    return None
