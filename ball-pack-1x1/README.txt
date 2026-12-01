Ball textures, 1:1 for a square DLS ball slot
=============================================

11 balls, 1024x1024, square spherical unwrap (equal detail everywhere).

Requested: Adidas Fussballliebe Euro 2024 Winter
+ Euro 2024 Final, Tango 12 Euro 2012, Azteca 1970,
  Nike Flight EPL Hi-Vis, Nike Control 26-27,
  Puma LaLiga 1 Adrenalina, Puma Stellar Nitro LaLiga,
  Derbystar Bundesliga, Uhlsport Attack ADDGLUE Red,
  Molten 100th Emperor's Cup

IMPORTANT — this is not a guarantee of a perfect fit.
A texture only fits DLS's ball exactly if it uses the same UV layout as the game's
own ball texture. This bake uses a spherical (latitude/longitude) unwrap, which is
the most common convention, but DLS's actual mapping has never been verified here.

If it comes out swirled or squashed, the fix is not a different size: the source
needs rebaking against DLS's real ball UV template. Send one stock DLS ball texture
and the converter can bake to that layout directly.

Rebake any time:
  npm run batch -- <dir> -o out --size 1024 --projection squareSphere
