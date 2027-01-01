# brew tap flisk-sh/code https://github.com/flisk-sh/code
# brew trust flisk-sh/code
# brew install --cask flisk-code
cask "flisk-code" do
  version :latest
  sha256 :no_check

  url "https://github.com/flisk-sh/code/releases/latest/download/Flisk-Code-macOS.dmg"
  name "Flisk Code"
  desc "Flisk Code for the Mac"
  homepage "https://github.com/flisk-sh/code"

  app "Flisk Code.app"

  # We pay Apple no signing fee: without this the Mac stops the app at its first opening.
  postflight do
    system_command "/usr/bin/xattr", args: ["-dr", "com.apple.quarantine", "#{appdir}/Flisk Code.app"], sudo: false
  end
end
