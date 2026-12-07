import axios from "axios";
const more = String.fromCharCode(8206);
const readMore = more.repeat(4001);

const poetURL = "https://poetrydb.org/";

const formatPoem = (poem) => {
  let mess = `\n-------------------------------------------------------------\n\n: ${poem.author} : \n-------------------------------------------------------------\n\nTitle: ${poem.title}\n\n-------------------------------------------------------------\n\n${readMore}`;
  Object.values(poem.lines || []).forEach((value) => {
    mess += value.trim() + "\n";
  });
  mess += "\n-------------------------------------------------------------";
  return mess;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, evv } = msgInfoObj;

  // No author given: return a random poem (pick a random author, then a
  // random poem by that author), as the description promises.
  if (args.length == 0) {
    try {
      const authorsRes = await axios.get(poetURL + "author", { timeout: 8000 });
      const authors = authorsRes.data.authors;
      if (!authors || !authors.length) {
        return sendMessageWTyping(
          from,
          { text: "Sorry, I could not load any poems right now. Please try again later." },
          { quoted: msg },
        );
      }
      const randomAuthor = authors[Math.floor(Math.random() * authors.length)];
      const poemsRes = await axios.get(poetURL + "author/" + encodeURIComponent(randomAuthor), {
        timeout: 8000,
      });
      const poems = poemsRes.data;
      if (!Array.isArray(poems) || !poems.length) {
        return sendMessageWTyping(
          from,
          { text: "Sorry, I could not load a poem right now. Please try again later." },
          { quoted: msg },
        );
      }
      const poem = poems[Math.floor(Math.random() * poems.length)];
      return sendMessageWTyping(from, { text: formatPoem(poem) }, { quoted: msg });
    } catch (err) {
      console.log(err);
      return sendMessageWTyping(
        from,
        { text: "Sorry, I could not load a poem right now. Please try again later." },
        { quoted: msg },
      );
    }
  }

  if (args.length == 1 && args[0].toLowerCase() == "authors") {
    await axios(poetURL + "/author", { timeout: 8000 })
      .then((res) => {
        try {
          let mess = `\n-------------------------------------------------------------\n\n:  *All AUTHORS* : \n\n${readMore}: -------------------------------------------------------------: \n\n`;
          let i = 1;
          Object.values(res.data.authors).forEach((value) => {
            mess += i++ + "- " + value.trim() + "\n";
          });
          mess += "\n-------------------------------------------------------------";
          sendMessageWTyping(from, { text: mess }, { quoted: msg });
        } catch {
          sendMessageWTyping(from, { text: res.data.reason }, { quoted: msg });
        }
      })
      .catch((err) => {
        console.log(err);
        sendMessageWTyping(
          from,
          { text: "Sorry, I could not load the authors list right now. Please try again later." },
          { quoted: msg },
        );
      });
    return;
  }
  if (args.includes("author") && args.includes("title")) {
    let author = evv
      .substring(evv.indexOf("author") + 7, evv.lastIndexOf("title"))
      .trim()
      .split(" ")
      .join("%20");
    let title = evv
      .substring(evv.indexOf("title") + 6)
      .trim()
      .split(" ")
      .join("%20");
    if (title == "")
      return sendMessageWTyping(from, { text: `Enter the title/author.` }, { quoted: msg });
    await axios(poetURL + "author,title/" + author + ";" + title, { timeout: 8000 })
      .then((res) => {
        try {
          let mess = `\n-------------------------------------------------------------\n\n: ${res.data[0].author} : \n-------------------------------------------------------------\n\nTitle ${res.data[0].title}\n\n-------------------------------------------------------------\n\n${readMore}`;
          Object.values(res.data[0].lines).forEach((value) => {
            mess += value.trim() + "\n";
          });
          mess += "\n-------------------------------------------------------------";
          sendMessageWTyping(from, { text: mess }, { quoted: msg });
        } catch {
          sendMessageWTyping(from, { text: res.data.reason }, { quoted: msg });
        }
      })
      .catch((err) => {
        console.log(err);
        sendMessageWTyping(
          from,
          { text: "Sorry, I could not find that poem right now. Please try again later." },
          { quoted: msg },
        );
      });
  } else if (args.includes("author")) {
    let author = evv
      .substring(evv.indexOf("author") + 7)
      .trim()
      .split(" ")
      .join("%20");
    await axios(poetURL + "author/" + author + "/title", { timeout: 8000 })
      .then((res) => {
        try {
          let mess = `\n-------------------------------------------------------------\n\n:  *${author}*'s Work  : \n\n${readMore}: -------------------------------------------------------------: \n\n`;
          let i = 1;
          Object.values(res.data).forEach((value) => {
            mess += i++ + "- " + value.title.trim() + "\n";
          });
          mess += "\n-------------------------------------------------------------";
          sendMessageWTyping(from, { text: mess }, { quoted: msg });
        } catch {
          sendMessageWTyping(from, { text: res.data.reason }, { quoted: msg });
        }
      })
      .catch((err) => {
        sendMessageWTyping(
          from,
          { text: "Sorry, I could not find poems by that author right now. Please try again later." },
          { quoted: msg },
        );
        console.log(err);
      });
  } else {
    sendMessageWTyping(from, { text: `Must include author in command` }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["qpt", "qpoetry"],
  desc: "Get a random poem, optionally by author.",
  usage: "qpoetry | qpoetry <author> | qpoetry authors",
  handler,
});
