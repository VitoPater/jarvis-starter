# Kamera

Hore v lište klikni na **Kamera**. Objaví sa okno s tvojou kamerou a od tej chvíle platia dve veci: Jarvis sa cez ňu
vie pozrieť, keď sa ho na niečo opýtaš, a rukou vieš ovládať kurzor bez myši.

## Jarvis vidí

Opýtaj sa ho normálne, hlasom alebo písmom:

- „Čo držím v ruke?"
- „Pozri sa na môj stôl. Čo by si odtiaľto upratal?"
- „Čo som práve spravil?"
- „Sedí mi táto košeľa k saku?"

Jarvis sa pozrie (okno kamery to ukáže: rohy sa roztvoria a obrazom prejde čiara) a odpovie. Dostane záber tej chvíle
a k nemu pás malých záberov z posledných sekúnd, takže vie povedať aj to, čo si práve urobil.

Kameru nemusíš zapínať vopred. Keď je vypnutá a opýtaš sa na niečo pred ňou, zapne si ju sám a povie ti to.
Vypneš ju vetou „vypni kameru", krížikom v okne alebo čipom.

## Ovládanie rukami

| Gesto | Čo spraví |
|---|---|
| ruka pred kamerou | kurzor ide za dlaňou |
| štipnutie (palec a ukazovák k sebe a od seba) | klik |
| štipnutie a pohyb ruky | ťahanie: otáča svet, posúva okno kamery |
| obe ruky zoštipnuté, od seba alebo k sebe | priblíženie a oddialenie |

Kým držíš štipnutie na mieste, kurzor stojí, takže klik padne tam, kam si mieril. Oblúk okolo kurzora ukazuje,
ako blízko je štipnutie. Vnútri každej planéty je vľavo hore veľké tlačidlo **Opustiť**.

Okno kamery si chyť (myšou alebo štipnutím) a polož, kam chceš. Jarvis si miesto zapamätá.

## Súkromie

- Kým sa Jarvis nepozrie, obraz z kamery nikam neodchádza a nikde sa neukladá. Spracúva sa v okne Jarvisa, v tvojom
  počítači: ruky sa hľadajú tam a posledných pár sekúnd sa drží len v pamäti okna.
- Keď sa pozrie, pošle sa záber tej chvíle a pás z posledných sekúnd tomu AI, na ktorom Jarvis beží (Claude, ChatGPT
  alebo Gemini), rovnako ako tvoja otázka. Pozerá sa len vtedy, keď sa pýtaš na niečo pred kamerou, nikdy sám od seba,
  a okno kamery každý pohľad ukáže.
- Zábery pohľadu sú v `data/cache/camera/` len dovtedy, kým ich Jarvis prečíta: ostáva ich najviac pár a po desiatich
  minútach sa mažú.
- Ruky hľadá model MediaPipe Hand Landmarker (Google, licencia Apache 2.0). Súbor modelu (7,8 MB) sa stiahne raz,
  pri prvom zapnutí, a Jarvis overí jeho kontrolný súčet. Potom funguje bez internetu.
- Kamera svieti len vtedy, keď je okno Kamera zapnuté.

## Keď to nejde

- **„Kamera je zamietnutá":** povoľ kameru pre appku, v ktorej Jarvis beží. macOS: Nastavenia systému → Súkromie
  a bezpečnosť → Kamera. V prehliadači klikni na ikonu kamery v riadku s adresou.
- **Jarvis povie, že kamera neodpovedá:** okno Jarvisa musí byť otvorené na tomto počítači. Z mobilu sa cez kameru
  počítača pozrie len vtedy, keď na počítači Jarvis beží.
- **Appka na plochu z verzie pred 1.5.0** kameru nepozná: zostav ju nanovo, `sh hud/desktop/build.sh`.
- **Kurzor skáče alebo ruku stráca:** pomôže svetlo spredu a ruka 40 až 80 cm od kamery, celá v zábere.
- **Klik sa nechytá:** štipni krátko a ruku pri tom nehýb. Dlhší pohyb počas štipnutia je ťahanie.
- **Píše „bez ovládania rukami":** model na ruky sa nepodarilo stiahnuť (bez internetu pri prvom zapnutí). Jarvis cez
  kameru vidí aj tak, ruky sa pridajú pri ďalšom zapnutí.
