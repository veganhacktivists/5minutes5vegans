<?php

namespace Tests\Feature;

use App\Http\Controllers\FeedController;
use App\Models\Tweet;
use Illuminate\Database\Eloquent\Factories\Sequence;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\App;
use Mcamara\LaravelLocalization\Middleware\LaravelLocalizationRedirectFilter;
use Mcamara\LaravelLocalization\Middleware\LocaleSessionRedirect;
use Tests\TestCase;

class FeedTest extends TestCase
{
    use RefreshDatabase;

    public function testTheFeedShowsOnlyTheLatestFiftyTweets()
    {
        Tweet::factory()->count(105)
            ->state(new Sequence(fn (Sequence $sequence) => ['id' => (string) (1000 + $sequence->index), 'lang' => 'en']))
            ->create();

        $tweets = (new FeedController)()->getData()['tweets'];

        $this->assertCount(50, $tweets);
        $this->assertEquals(1104, $tweets->first()->id);
        $this->assertEquals(1055, $tweets->last()->id);
    }

    // The nav is on the page twice, for phones and for the sidebar
    public function testNoIdIsUsedTwiceOnTheFeed()
    {
        $this->withoutVite();
        $this->withoutMiddleware([LaravelLocalizationRedirectFilter::class, LocaleSessionRedirect::class]);
        Tweet::factory()->count(3)->create(['lang' => 'en']);

        $html = $this->get(route('feed'))->assertOk()->getContent();

        preg_match_all('/\sid="([^"]+)"/', $html, $matches);
        $repeated = array_keys(array_filter(array_count_values($matches[1]), fn ($count) => $count > 1));
        $this->assertSame([], $repeated);
    }

    public function testCardsCarryThePostIdAndTimeForTheBrowser()
    {
        $tweet = Tweet::factory()->make(['id' => '1234', 'lang' => 'en', 'date' => '2026-09-25 10:00:00']);

        $this->view('inc.twitter', ['tweets' => collect([$tweet])])
            ->assertSee('data-post="1234"', false)
            ->assertSee('<time datetime="2026-09-25T10:00:00+00:00">', false)
            ->assertSee('Reply on X');
    }

    public function testAPostIsShownInFullAndItsMarkupStaysText()
    {
        // X sends &, < and > as entities
        $tweet = Tweet::factory()->make(['id' => '1234', 'lang' => 'en', 'text' => 'I &lt;3 animals &amp; spend <500 a week <script>alert(1)</script> &lt;img src=x onerror=alert(2)&gt; bye']);

        $this->view('inc.twitter', ['tweets' => collect([$tweet])])
            ->assertSee('<p class="body">I &lt;3 animals &amp; spend &lt;500 a week &lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(2)&gt; bye</p>', false)
            ->assertDontSee('<script>alert(1)', false)
            ->assertDontSee('<img src=x', false);
    }

    public function testLargePostIdsStayIntactInLinks()
    {
        $id = '9999999999999999999';
        $tweet = Tweet::factory()->create(['id' => $id, 'lang' => 'en']);

        $this->view('inc.twitter', ['tweets' => collect([$tweet])])
            ->assertSee('data-post="'.$id.'"', false)
            ->assertSee('/status/'.$id.'"', false);
    }

    public function testAnEmptyFeedLinksToTheEnglishOne()
    {
        App::setLocale('it');

        $this->view('inc.twitter', ['tweets' => collect()])
            ->assertSee('Nessun post recente in questa lingua.')
            ->assertSee('Vedi i post in inglese')
            ->assertSee('/en"', false);
    }

    public function testAnEmptyEnglishFeedDoesNotLinkToItself()
    {
        $this->view('inc.twitter', ['tweets' => collect()])
            ->assertSee('No recent posts in this language.')
            ->assertDontSee('See English posts');
    }

    public function testPostsOlderThanSixtyDaysAreLeftOut()
    {
        Tweet::factory()->create(['id' => '2001', 'lang' => 'en', 'date' => now()->subDays(59)]);
        Tweet::factory()->create(['id' => '2002', 'lang' => 'en', 'date' => now()->subDays(61)]);

        $tweets = (new FeedController)()->getData()['tweets'];

        $this->assertEquals(['2001'], $tweets->pluck('id')->all());
    }

    public function testTheFeedSaysWhatItIsWhenThereArePosts()
    {
        $this->view('inc.twitter', ['tweets' => collect([Tweet::factory()->make(['id' => '3001', 'lang' => 'en'])])])
            ->assertSee('These are posts from people on X who are thinking about going vegan.')
            ->assertSee('How does it work?')
            ->assertSee('Got it');
    }

    public function testAnEmptyFeedHasNoIntro()
    {
        $this->view('inc.twitter', ['tweets' => collect()])->assertDontSee('feed-intro');
    }

    public function testEveryLanguageCanSayHowManyPostsWereOpened()
    {
        foreach (['You opened 1 post. Thank you!', 'You opened :count posts. Thank you!'] as $line) {
            foreach (array_keys(config('laravellocalization.supportedLocales')) as $locale) {
                if ($locale !== 'en') {
                    $this->assertNotSame($line, __($line, [], $locale), "$locale: $line");
                }
            }
        }
        $this->assertStringContainsString(':count', __('You opened :count posts. Thank you!', [], 'de'));
    }

    public function testEveryLanguageHasTheIntro()
    {
        foreach (array_keys(config('laravellocalization.supportedLocales')) as $locale) {
            $this->assertNotSame('landing.intro', __('landing.intro', [], $locale), $locale);

            if ($locale !== 'en') {
                $this->assertNotSame(__('landing.intro', [], 'en'), __('landing.intro', [], $locale), $locale);
                $this->assertNotSame('Got it', __('Got it', [], $locale), $locale);
            }
        }
    }
}
