// @vitest-environment jsdom
import {describe,it,expect} from 'vitest';
import {matchPodcastEpisode,parsePodcastFeed,publicHttps} from './podcastRss';
const FEED='https://publisher.example/feed';
const xml=`<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
<item><title>The Psychology of Winning | Gio Valiante | FO605 Raj Shamani</title><guid>gio</guid><enclosure url="https://publisher.example/gio.mp3" type="audio/mpeg" length="114076942"/><itunes:duration>01:58:49</itunes:duration></item>
<item><title>Why Your Communication Makes People Ignore You | Vinh Giang | FO588 Raj Shamani</title><guid>vinh</guid><enclosure url="https://publisher.example/vinh.mp3" type="audio/mpeg" length="136675577"/><itunes:duration>02:22:22</itunes:duration></item>
<item><title>YouTube clip</title><guid>yt</guid><enclosure url="https://www.youtube.com/watch?v=abcdefghijk" type="audio/mpeg"/></item>
</channel></rss>`;
describe('publisher RSS audio identity',()=>{
 const rows=()=>parsePodcastFeed(xml,FEED);
 it('matches publisher title changes by episode number AND guest',()=>{
   const gio=matchPodcastEpisode('Train Your Brain to Win: Focus & Confidence | Gio Valiante | FO605',rows());
   expect(gio.guid).toBe('gio');expect(gio.duration).toBe(7129);expect(gio.bytes).toBe(114076942);
   expect(matchPodcastEpisode('Why People Ignore You | Vinh Giang | FO588 Raj Shamani',rows()).guid).toBe('vinh');
 });
 it('does not accept a YouTube enclosure',()=>expect(rows().map(x=>x.guid)).toEqual(['gio','vinh']));
 it('does not infer based only on a numeric episode id',()=>expect(()=>matchPodcastEpisode('Different guest | FO605',rows())).toThrow());
 it('does not select ambiguous matches',()=>expect(()=>matchPodcastEpisode('Train Your Brain | Gio Valiante | FO605',[...rows(),rows()[0]])).toThrow());
 it('rejects insecure, private or YouTube URLs',()=>{for(const url of ['http://publisher.example/a','https://youtu.be/abc','https://foo.googlevideo.com/a','https://127.0.0.1/a','https://localhost/a','https://user:pass@publisher.example/a'])expect(()=>publicHttps(url)).toThrow();});
 it('rejects HTML/nonfeed content',()=>expect(()=>parsePodcastFeed('<html>hello</html>',FEED)).toThrow());
});
